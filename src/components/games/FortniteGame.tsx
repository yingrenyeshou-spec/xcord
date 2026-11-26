"use client";
// フォートナイト（3Dバトルロイヤル）の描画・UI班。
// ロジックは src/lib/fortniteEngine.ts、音は src/lib/fortniteAudio.ts に委譲し、
// ここは「three シーン + 入力 + HUD + 画面遷移」だけを担当する。
// three は動的 import のみ（トップレベル import 禁止）。/games を開くまで three を読まない。
import { useCallback, useEffect, useRef, useState, type CSSProperties, type TouchEvent as ReactTouchEvent } from "react";
import { useFullscreen } from "@/lib/useFullscreen";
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
  nearestWeaponLoot,
  drainSoundEvents,
  LAUNCHPAD_RADIUS,
  PICKAXE_SWING_TIME,
  CHEST_HUM_RANGE,
} from "@/lib/fortniteEngine";
import { DUEL_WIN_VCOINS, DUEL_WIN_XP, startDuel } from "@/lib/fortniteDuel";
// フォートナイト Plan B：サーバー権威 1v1 オンライン対戦（2026-11-25・C班）。
// 入力送信（fortniteOnlineNet.ts）＋スナップショット反映（fortniteOnlineApply.ts）。
// オンライン中はローカルの updateGame を回さず、20Hz のスナップショットだけ
// で state.player / state.bots[0] を動かす（描画・カメラ・HUD は既存経路）。
import { applyOnlineSnapshot, buildOnlineInput } from "@/lib/fortniteOnlineApply";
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
import { canPlacePiece, pieceBlocksPoint, pieceEditTiles, pieceTarget } from "@/lib/fortniteBuild";
import { fovForWeapon, getWeapon, crosshairGapPx, compassHeadingDeg, compassLabel, shotBlipSizePx, isScopedWeapon } from "@/lib/fortniteCombat";
import { buildFortniteFace } from "@/lib/fortniteFace";
import { buildTerrainMesh, buildBuildings, buildChestMesh, setChestOpened } from "@/lib/fortniteWorld";
import { buildScenery } from "@/lib/fortniteScenery";
import FortniteMapOverlay, { type FortniteMapData } from "@/components/games/FortniteMapOverlay";
import FortniteControlsHint from "@/components/games/FortniteControlsHint";
import {
  CREATIVE_FLY_DOUBLE_PRESS_MS,
  CREATIVE_PIECE_LIMIT,
  CREATIVE_TIME_LIMIT_LABELS,
  applyIslandPieces,
  clearCreativeSlot,
  creativeTimeUp,
  exportCreativeIsland,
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
  spatialParams,
  startLobbyBgm,
  stopLobbyBgm,
  startEmoteMusic,
  stopEmoteMusic,
  startBotEmoteMusic,
  updateBotEmoteMusic,
  stopBotEmoteMusic,
  stopAllBotEmoteMusic,
  startGliderWind,
  setGliderWindLevel,
  stopGliderWind,
  startStormWind,
  stopStormWind,
  stopAllAudioLoops,
  footstepSoundForSurface,
  footstepSurfaceAt,
  footstepVolumeMult,
  visualBearing,
  visualKindForSound,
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
  CONTRAIL_TRAIL_MAX_POINTS,
  SPRAY_COOLDOWN_MS,
  SPRAY_LIFETIME_MS,
  SPRAY_MAX_COUNT,
  contrailForBot,
  contrailSegmentColor,
  getEquippedContrail,
  getEquippedGlider,
  getEquippedPickaxe,
  getEquippedSkin,
  getEquippedSpray,
  sprayGroundPoint,
  updateContrailTrail,
  type ContrailDef,
  type GliderShape,
  type SprayDef,
} from "@/lib/fortniteCosmetics";
import {
  EMOTE_ONE_SHOT_SECONDS,
  emotePose,
  getEmoteById,
  getEmoteWheel,
  getFavoriteWheel,
  setRecentEmoteId,
  type EmoteDef,
} from "@/lib/fortniteEmotes";
import {
  canStartEmote,
  isEmoteBlockedPosture,
  resolveEmoteSprint,
  shouldCancelEmote,
} from "@/lib/fortniteEmoteRules";
import {
  POINTER_LOCK_SETTLE_MS,
  clampMouseDelta,
  loadFortniteSettings,
  mouseLookDelta,
  resolveSprintInput,
  saveFortniteSettings,
  keyLabel,
  mouseButtonCode,
  type FortniteSettings,
} from "@/lib/fortniteSettings";
import FortniteSettingsPanel from "./FortniteSettings";
import { applyMatchResult, type MatchRewards } from "@/lib/fortniteProgress";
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
  type KillFeedEntry,
  type Prop,
  type SavedStats,
  type StormState,
  type TeamSize,
  type Vec3,
  type WeaponInst,
} from "@/lib/fortniteTypes";

type Quality = "low" | "medium" | "high";
type Screen = "lobby" | "bus" | "playing" | "paused" | "victory" | "defeat";

const QUALITY_KEY = "xcord:fortnite-quality";
const QUALITY_LABELS: Record<Quality, string> = { low: "低", medium: "中", high: "高" };
const QUALITY_SETTINGS: Record<
  Quality,
  { pixelRatio: number; shadows: boolean; fogNear: number; fogFar: number; drawDistance: number }
> = {
  low: { pixelRatio: 1.0, shadows: false, fogNear: 60, fogFar: 250, drawDistance: 250 },
  medium: { pixelRatio: 1.5, shadows: false, fogNear: 80, fogFar: 350, drawDistance: 350 },
  high: { pixelRatio: 2.0, shadows: true, fogNear: 100, fogFar: 500, drawDistance: 500 },
};

/**
 * 近くで踊っているボットを探す（1902 #2。シンクロ参加・ミミック共用）。
 * ループするダンスエモート中で、開始から 30 秒以内のものだけ対象
 * （ボット側で消し忘れた古いエモート状態を拾わないため）。
 * teammatesOnly=true なら味方ボットだけ。見つからなければ null。
 */
function nearestDancingBot(
  state: GameState | null,
  maxDist: number,
  teammatesOnly: boolean,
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
  ammoReserve: number;
  materials: Record<BuildMaterial, number>;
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
  /** 現在の実効拡散（ラジアン。クロスヘア用。2026-11-26 C班 #6）。 */
  spreadNow: number;
  /** スコープ付き武器で ADS 中か（0702 #5。スコープ枠オーバーレイ表示用）。 */
  scopedAiming: boolean;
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
    ammoReserve: 0,
    materials: { wood: 0, brick: 0, metal: 0 },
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
    healingLeft: 0,
    healingKind: null,
    interactProgress: null,
    interactKind: null,
    nearChest: false,
    editing: false,
    editingTile: null,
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
    spreadNow: 0,
    scopedAiming: false,
    yaw: 0,
    playerPos: { x: 0, y: 0, z: 0 },
    botDots: [],
    allies: [],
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
  /** コントレイルの軌跡（0502 #2。降下中のみ表示する THREE.Line＋点列）。 */
  contrail?: {
    line: InstanceType<ThreeModule["Line"]>;
    points: Vec3[];
    def: ContrailDef | null;
    /** dots スタイルの間引き用フレームカウンタ。 */
    tick: number;
  };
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
}

/** 三人称カメラ距離は固定 6m（見回り項目 (2)：ホイールズーム廃止）。 */
const CAM_DIST = 6;
/** 視点ピッチのクランプ ±1.45rad（約±83°。見回り項目 (12)：±1.2rad から緩和）。 */
const PITCH_LIMIT = 1.45;
/** 通常時のカメラ FOV・ADS・スコープの FOV は fortniteCombat.ts の
 * BASE_FOV・ADS_FOV・SCOPE_FOV（0702 #5。腰だめ 70・ADS 55・スコープ 20）。 */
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
      `${keyLabel(k.moveForward)}${keyLabel(k.moveBack)}${keyLabel(k.moveLeft)}${keyLabel(k.moveRight)} 移動 / マウス 視点 / ` +
      `${keyLabel(k.buildMode)} 建築モード / 建築中 ${keyLabel(k.buildWall)} 壁・${keyLabel(k.buildFloor)} 床・${keyLabel(k.buildStair)} 階段・${keyLabel(k.buildRoof)} 屋根 / ` +
      `${keyLabel(k.cycleMaterial)} 素材切替 / ${keyLabel(k.editBuild)} エディット / Delete 狙ったピースを削除 / ` +
      `Space二回押し 飛行（飛行中 Space 上昇・C 下降・${keyLabel(k.sprint)} 2倍速） / ` +
      `Space ジャンプ / ${keyLabel(k.mute)} ミュート / Esc ポーズ（島の設定・保存）`
    );
  }
  // ゼロビルドでは建築キー（Q・B・壁/床/階段/屋根）の説明を出さない。
  const buildPart =
    mode === "zeroBuild"
      ? `建築なし（ゼロビルド）/ Space 落下中にグライダー再展開 / `
      : `${keyLabel(k.buildMode)} 建築モード / 建築中 ${keyLabel(k.buildWall)} 壁・${keyLabel(k.buildFloor)} 床・${keyLabel(k.buildStair)} 階段・${keyLabel(k.buildRoof)} 屋根 / ` +
        `${keyLabel(k.cycleMaterial)} 素材切替 / `;
  return (
    `${keyLabel(k.moveForward)}${keyLabel(k.moveBack)}${keyLabel(k.moveLeft)}${keyLabel(k.moveRight)} 移動 / マウス 視点 / ` +
    `クリック 発射 / 右クリック 照準 / 中クリック マーカー / ホイール 武器切替 / 1〜6 武器切替（6＝つるはし） / ` +
    buildPart +
    `${keyLabel(k.reload)} リロード / ${keyLabel(k.sprint)} ダッシュ / ${keyLabel(k.autoRun)} オートラン / ` +
    `${keyLabel(k.crouch)} しゃがみ / Space ジャンプ・降下 / ${keyLabel(k.heal)} 回復 / ${keyLabel(k.harvest)} つるはし / ` +
    `${keyLabel(k.interact)} 宝箱を開ける（長押し）・武器を拾う（タップ） / ${keyLabel(k.dropWeapon)} 今の武器を落とす / Tab・I インベントリ / ジャンプパッドに乗ると高く跳ぶ / ` +
    `${keyLabel(k.mute)} ミュート / Esc ポーズ / 設定はロビー・ポーズ画面から`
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
      : `${keyLabel(k.buildMode)} 建築 / `;
  return (
    `${keyLabel(k.moveForward)}${keyLabel(k.moveBack)}${keyLabel(k.moveLeft)}${keyLabel(k.moveRight)} 移動 / マウス 視点 / ` +
    `クリック 発射 / 右クリック 照準 / ホイール 武器切替 / ` +
    buildPart +
    `${keyLabel(k.reload)} リロード / Space ジャンプ / ${keyLabel(k.heal)} 回復 / ` +
    `${keyLabel(k.interact)} 使う / Esc ポーズ`
  );
}

export default function FortniteGame() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef<GameState | null>(null);
  const threeRef = useRef<ThreeCtx | null>(null);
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
  /** ピン／マーカー（1102 #8。中クリックで置く。60秒で消える。danger = 危険マーカー（2102 #4））。 */
  const markerRef = useRef<{ x: number; y: number; z: number; at: number; danger: boolean } | null>(null);
  /** タッチの仮想ジョイスティック（1102 #1）。 */
  const touchMoveRef = useRef({ active: false, x: 0, z: 0, sprint: false });
  /** タッチのジャンプボタン押下中か（1102 #1）。 */
  const touchJumpRef = useRef(false);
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
  const pulsesRef = useRef({
    reload: false,
    toggleBuild: false,
    buildPiece: null as BuildPieceType | null,
    buildMaterial: null as BuildMaterial | null,
    placeBuild: false,
    harvest: false,
    useHeal: false,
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
  });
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
  const onlineLastInputAtRef = useRef(0);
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
  /** 開封音を鳴らし済みの宝箱 id（新しい試合でリセットする）。 */
  const openedChestIdsRef = useRef<Set<number>>(new Set());
  /** 宝箱の環境音（ハム音）を最後に鳴らした時刻（ms）。 */
  const lastChestHumAtRef = useRef(0);
  /** エモートホイールを開いているか（state と同期する ref。キーハンドラ・ループから読む）。 */
  const [emoteWheelOpen, setEmoteWheelOpenState] = useState(false);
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
    { id: number; kind: VisualSoundKind; bearing: number; at: number }[]
  >([]);
  const visualSoundIdRef = useRef(0);
  /** コンパスの銃声ブリップ（2026-11-26 C班 #7。2秒で消える。音の可視化設定にはゲートしない）。 */
  const [shotBlips, setShotBlips] = useState<
    { id: number; bearing: number; dist: number; at: number }[]
  >([]);
  const shotBlipIdRef = useRef(0);
  /** 可視化アイコンの最終整理時刻（ms。期限切れアイコンの掃除用）。 */
  const lastVisualPruneAtRef = useRef(0);
  /** ボットのグライダー風音を最後に鳴らした時刻（ms。1902 #6）。 */
  const lastBotGliderWindAtRef = useRef(0);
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
  /** フルスクリーン（Fキーはつるはし KeyF と衝突するため無効・ボタンだけ）。 */
  const { isFullscreen, isSupported, toggle } = useFullscreen(mountRef, { enableFKey: false });
  /**
   * ポインターロック取得時刻（performance.now()。2026-11-26 マウスC）。
   * onLockChange がロック取得時に記録し、onMouseMove が取得直後の
   * イベント（ロック外れ中の蓄積分が載ることがある）を捨てるのに使う。
   */
  const lockAcquiredAtRef = useRef(0);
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
  /** 仮想ジョイスティックのノブの表示位置（px。中心からのオフセット。1102 #1）。 */
  const [stickKnob, setStickKnob] = useState({ x: 0, y: 0 });
  /** コントローラー接続中か（1102 #2。HUD の表示用）。 */
  const [padConnected, setPadConnected] = useState(false);
  /** インベントリ画面を開いているか（1502項目8。Tab／Iで開く簡易版）。 */
  const [inventoryOpen, setInventoryOpen] = useState(false);
  const inventoryOpenRef = useRef(false);
  /** インベントリで選択中のスロット（並べ替え用。null = 未選択）。 */
  const [inventorySelected, setInventorySelected] = useState<number | null>(null);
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
  const [marker, setMarker] = useState<{ x: number; y: number; z: number; at: number; danger: boolean } | null>(null);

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
    // 音量スライダーの変更をオーディオへ即反映する（#18）。
    try {
      setVolumes(next.volume);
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
   */
  const pushVisualSound = useCallback(
    (kind: VisualSoundKind, source: { x: number; z: number }) => {
      const st = stateRef.current;
      if (!st || !settingsRef.current.visualizeSoundEffects) return;
      const bearing = visualBearing(source, st.player.pos, yawRef.current);
      const id = ++visualSoundIdRef.current;
      const at = performance.now();
      setVisualSounds((prev) =>
        [...prev.filter((v) => at - v.at < 2500), { id, kind, bearing, at }].slice(-8),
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
        if (def.music) {
          // ループ音楽のエモートはループ再生、それ以外は1回だけ鳴らす。
          if (def.loop) startEmoteMusic(def.music);
          else playSound(def.music);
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
   * スプレーを使う（0502 #3。Yキー・設定で変更可）。
   * 装備中のスプレーをプレイヤーの前方 2.5m の地面に貼る。貼れるのは
   * 地上にいるときだけ（グライダー中・空中・死亡時は不可）。3秒の
   * クールダウンあり。20枚を超えたら古いものから消え、60秒で自然に消える。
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
    const target = sprayGroundPoint(p.pos, yawRef.current);
    const y = st.world.heightAt(target.x, target.z) + 0.06;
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
    // 地面に寝かせる（rotation.z は寝かせる前に面内で回す＝向き合わせ）。
    mesh.rotation.set(-Math.PI / 2, 0, -yawRef.current);
    mesh.position.set(target.x, y, target.z);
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
    if (document.pointerLockElement) document.exitPointerLock();
  }, []);

  // エモートホイールを閉じる（ポインターロックを取り直す）。
  const closeEmoteWheel = useCallback(() => {
    if (!emoteWheelOpenRef.current) return;
    emoteWheelOpenRef.current = false;
    setEmoteWheelOpenState(false);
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
    c.scene.fog = new c.THREE.Fog(0x87ceeb, s.fogNear, s.fogFar);
    c.camera.far = s.drawDistance + 200;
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

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio));
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    renderer.shadowMap.enabled = q.shadows;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x87ceeb);
    scene.fog = new THREE.Fog(0x87ceeb, q.fogNear, q.fogFar);

    const camera = new THREE.PerspectiveCamera(70, mount.clientWidth / Math.max(1, mount.clientHeight), 0.1, q.drawDistance + 200);

    const hemi = new THREE.HemisphereLight(0xbfdfff, 0x4a7c3a, 0.9);
    scene.add(hemi);
    const dirLight = new THREE.DirectionalLight(0xfff2d9, 1.6);
    dirLight.position.set(300, 500, 200);
    dirLight.castShadow = q.shadows;
    dirLight.shadow.mapSize.set(2048, 2048);
    dirLight.shadow.camera.left = -260;
    dirLight.shadow.camera.right = 260;
    dirLight.shadow.camera.top = 260;
    dirLight.shadow.camera.bottom = -260;
    dirLight.shadow.camera.far = 1200;
    scene.add(dirLight);

    // 地形（2026-11-26 Team D）：SEG=128・到達可能な色閾値で起伏を出す。
    // 旧コードは SEG=64 で丘が潰れ、色閾値（h>55・h>28）が到達不能で
    // 砂と草の2色しか出なかった。
    const terrainBuilt = buildTerrainMesh(THREE, world, 128);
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
    const stormMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(1, 1, 220, 48, 1, true),
      new THREE.MeshBasicMaterial({ color: 0x9c27b0, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }),
    );
    stormMesh.position.set(0, 110, 0);
    scene.add(stormMesh);

    // バス: 細長い箱 + 気球
    const busGroup = new THREE.Group();
    const busBody = new THREE.Mesh(boxGeo, new THREE.MeshLambertMaterial({ color: 0x2f6fd0 }));
    busBody.scale.set(14, 3, 4);
    busGroup.add(busBody);
    const balloon = new THREE.Mesh(
      new THREE.SphereGeometry(6, 12, 10),
      new THREE.MeshLambertMaterial({ color: 0xe74c3c }),
    );
    balloon.position.y = 9;
    busGroup.add(balloon);
    busGroup.visible = false;
    scene.add(busGroup);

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
      stormMesh,
      busGroup,
      propMeshes,
      lootGeo: new THREE.BoxGeometry(0.9, 0.9, 0.9),
      // 建築ゴースト（1502項目11）：建築モードで配置先セルに半透明で表示。
      // 置ける場所は緑、置けない場所は赤。色・位置・大きさだけ毎フレーム更新する。
      ghostMesh: (() => {
        const m = new THREE.Mesh(
          new THREE.BoxGeometry(4, 4, 4),
          new THREE.MeshBasicMaterial({ color: 0x4caf50, transparent: true, opacity: 0.35, depthWrite: false }),
        );
        m.visible = false;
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
    if (isPlayer) {
      try {
        const equipped = getEquippedSkin();
        playerShirt = new THREE.Color(equipped.shirtColor).getHex();
        playerSkinColor = new THREE.Color(equipped.skinColor).getHex();
        playerPants = new THREE.Color(equipped.pantsColor).getHex();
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
    }
    const group = new THREE.Group();
    const mat = new THREE.MeshLambertMaterial({ color });
    const skin = new THREE.MeshLambertMaterial({ color: isPlayer ? playerSkinColor : 0xf2c89b });
    const pants = new THREE.MeshLambertMaterial({ color: isPlayer ? playerPants : 0x333333 });    const box = (w: number, h: number, d: number, m: InstanceType<ThreeModule["Material"]>, x: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      group.add(mesh);
      return mesh;
    };
    box(0.9, 1.0, 0.5, mat, 0, 1.35, 0); // 胴
    const head = box(0.55, 0.55, 0.55, skin, 0, 2.15, 0); // 頭
    // 顔（2026-11-26 Team B）：頭の前面に薄く載せるだけ。頭のサイズ・位置・
    // 当たり判定は変えない。肌色は装備スキン（プレイヤー）/ 0xf2c89b（ボット）。
    head.add(buildFortniteFace(THREE, { skinColor: isPlayer ? playerSkinColor : 0xf2c89b }));
    const armL = box(0.28, 0.9, 0.28, mat, -0.62, 1.35, 0);
    const armR = box(0.28, 0.9, 0.28, mat, 0.62, 1.35, 0);
    const legL = box(0.32, 0.85, 0.32, pants, -0.22, 0.43, 0);
    const legR = box(0.32, 0.85, 0.32, pants, 0.22, 0.43, 0);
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
      // 前の試合のループ音（勝利BGM・エモート音楽・風）を止める。
      stopAllAudioLoops();
    } catch {
      // 音班の実装待ちでも続行
    }
    // エモート・足音の状態をリセットする。
    activeEmoteRef.current = null;
    emoteWheelOpenRef.current = false;
    setEmoteWheelOpenState(false);
    footstepAccRef.current = new Map();
    // ボットのエモート音楽・スプレーの状態をリセットする（0502 #1/#3）。
    botEmoteOneShotPlayedRef.current = new Map();
    botEmoteMusicPlayingRef.current = new Set();
    clearSprays();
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
        gameMode === "br" || gameMode === "zeroBuild" ? teamSizeRef.current : undefined,
    });
    stateRef.current = state;
    resultSavedRef.current = false;
    notifiedQuestIdsRef.current = new Set();
    questPreviewSigRef.current = "";
    openedChestIdsRef.current = new Set();
    lastChestHumAtRef.current = 0;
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
        onlineLastInputAtRef.current = 0;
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
      playSound("bus");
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
      if (teamSize !== undefined && (mode === "br" || mode === "zeroBuild")) {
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
          playSound("victory");
          // ビクトリーロイヤルでは装備中のロビー音楽も流す（#17。
          // ロビー画面に戻る・次の試合開始時に止まる）。
          startLobbyBgm();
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
    },
    [setScreen],
  );

  // ---- メインループ ----
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let disposed = false;
    const loop = (now: number) => {
      if (disposed) return;
      raf = requestAnimationFrame(loop);
      const rawDt = (now - last) / 1000;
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
        let fwd = 0;
        let strafe = 0;
        if (keys.has(sk.moveForward)) fwd += 1;
        if (keys.has(sk.moveBack)) fwd -= 1;
        if (keys.has(sk.moveRight)) strafe += 1;
        if (keys.has(sk.moveLeft)) strafe -= 1;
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
            const dz = (v: number) => (Math.abs(v) < 0.18 ? 0 : v);
            padMoveX0 = dz(pad.axes[0] ?? 0);
            padMoveZ0 = -dz(pad.axes[1] ?? 0);
            const lookX = dz(pad.axes[2] ?? 0);
            const lookY = dz(pad.axes[3] ?? 0);
            yawRef.current -= lookX * 2.2 * dt;
            pitchRef.current = Math.max(
              -PITCH_LIMIT,
              Math.min(PITCH_LIMIT, pitchRef.current - lookY * 2.2 * dt),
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
            if (b(2) && !prev[2]) pulsesRef.current.reload = true;
            if (settingsRef.current.toggleCrouch && b(1) && !prev[1]) pulsesRef.current.crouchToggle = true;
            if (b(3) && !prev[3]) pulsesRef.current.toggleBuild = true;
            if (b(4) && !prev[4]) {
              pulsesRef.current.slot = ((p.currentSlot + 5) % 6) + 1;
            }
            if (b(5) && !prev[5]) {
              pulsesRef.current.slot = ((p.currentSlot + 1) % 6) + 1;
            }
            if (b(8) && !prev[8]) autoRunRef.current = !autoRunRef.current;
            gamepadPrevRef.current = pad.buttons.map((x) => x.pressed);
            // エイムアシスト（1102 #2）：パッドの照準・発射中に限る。
            // クロスヘアから 15°以内・60m以内の最も近い敵へ、毎秒 0.5rad
            // まで弱く寄せる（誤差の 30% ずつ）。マウスには適用しない。
            if (padAimingRef.current || padFiringRef.current) {
              const eyeY = p.pos.y + 1.5;
              let best: { yawErr: number; pitchErr: number; ang: number } | null = null;
              for (const t of state.bots) {
                if (!t.alive || isTeammate(t, p)) continue;
                const dx = t.pos.x - p.pos.x;
                const dy = t.pos.y + 1.0 - eyeY;
                const dz2 = t.pos.z - p.pos.z;
                const dist = Math.hypot(dx, dy, dz2);
                if (dist > 60 || dist < 1) continue;
                const targetYaw = Math.atan2(-dx, -dz2);
                let yawErr = targetYaw - yawRef.current;
                while (yawErr > Math.PI) yawErr -= Math.PI * 2;
                while (yawErr < -Math.PI) yawErr += Math.PI * 2;
                const horiz = Math.hypot(dx, dz2);
                const pitchErr = Math.atan2(dy, horiz) - pitchRef.current;
                const ang = Math.hypot(yawErr, pitchErr);
                if (ang > 0.26) continue; // 15°以内だけ
                if (!best || ang < best.ang) best = { yawErr, pitchErr, ang };
              }
              if (best) {
                const maxStep = 0.5 * dt;
                yawRef.current += Math.max(-maxStep, Math.min(maxStep, best.yawErr * 0.3));
                pitchRef.current = Math.max(
                  -PITCH_LIMIT,
                  Math.min(
                    PITCH_LIMIT,
                    pitchRef.current + Math.max(-maxStep, Math.min(maxStep, best.pitchErr * 0.3)),
                  ),
                );
              }
            }
          } else {
            padFiringRef.current = false;
            padAimingRef.current = false;
            padAimToggleRef.current = false;
            padCrouchHeldRef.current = false;
          }
        } catch {
          // Gamepad API が無くても遊べる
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
            keys.has(sk.moveForward) ||
            keys.has(sk.moveBack) ||
            keys.has(sk.moveLeft) ||
            keys.has(sk.moveRight);
          const wantsCancelAction =
            keys.has(sk.jump) || firingRef.current || padFiringRef.current;
          if (
            shouldCancelEmote({
              alive: state.player.alive,
              gliding: state.player.gliding,
              crouching: state.player.crouching,
              sliding: state.player.sliding,
              wantsCancelAction,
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
        p.input = {
          moveX: moveFrozen ? 0 : Math.max(-1, Math.min(1, moveX)),
          moveZ: moveFrozen ? 0 : Math.max(-1, Math.min(1, moveZ)),
          yaw: yawRef.current,
          pitch: pitchRef.current,
          firing: !actionFrozen && (firingRef.current || padFiringRef.current) && !p.buildMode,
          jump: !actionFrozen && (keys.has(sk.jump) || padJump || touchJumpRef.current),
          // ダッシュ（0702 #3）：常時ダッシュ（Sprint By Default）・
          // ダッシュトグル（Toggle Sprint）の設定を resolveSprintInput で
          // 反映する。エンジンの isSprinting は input.sprint を読むだけ。
          // トラバーサルエモート中はダッシュ不可（1502 #2。resolveEmoteSprint
          // が sprint を false にし、速度は歩行のままになる）。
          sprint: resolveEmoteSprint(
            traversalEmoting,
            resolveSprintInput(settingsRef.current, {
              shiftHeld: keys.has(sk.sprint),
              toggleOn: sprintToggleRef.current,
              autoRun: autoRunRef.current,
              padSprint,
              touchSprint: touchMoveRef.current.sprint,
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
          aiming: aimingRef.current || padAimingRef.current,
          // しゃがみ（2102 #2）：トグル方式はパルス、ホールド方式（既定）はレベル入力。
          // 両方送らない（エンジンは crouchHeld があればホールド方式で動く）。
          crouchToggle: settingsRef.current.toggleCrouch ? pulses.crouchToggle : undefined,
          crouchHeld: settingsRef.current.toggleCrouch
            ? undefined
            : keys.has(sk.crouch) || padCrouchHeldRef.current || touchCrouchHeldRef.current,
          // Eキー長押し＝インタラクト（P6。宝箱の開封は次フェーズで接続）。
          // タッチの「使う」ボタンも同じ扱い（E-06）。
          interactHeld: keys.has(sk.interact) || touchInteractHeldRef.current,
          // Gキー＝建築エディット切替パルス（P1）。
          toggleEdit: pulses.toggleEdit,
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
        } as InputWithEngineExtras;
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
        pulses.pickupWeapon = false;
        pulses.dropWeapon = false;
        pulses.slot = 0;
        // オンライン 1v1（Plan B）：組み立てた入力を 20Hz でサーバーへ送る。
        // 位置・体力・スコアは送らない（サーバー権威。スナップショットで受ける）。
        // 建築・回復などの Plan B 対象外の入力は buildOnlineInput が落とす。
        if (isOnlineDuel && now - onlineLastInputAtRef.current >= 50) {
          onlineLastInputAtRef.current = now;
          try {
            sendOnlineInput(
              buildOnlineInput({
                moveX: p.input.moveX,
                moveZ: p.input.moveZ,
                yaw: p.input.yaw,
                pitch: p.input.pitch,
                firing: p.input.firing,
                jump: p.input.jump,
                sprint: p.input.sprint,
                reload: p.input.reload,
                aiming: p.input.aiming,
                crouchHeld: p.input.crouchHeld,
                slot: p.input.slot,
              }),
            );
          } catch {
            // 送信失敗は次フレームで送り直す（入力は毎フレーム作り直すため）
          }
        }
        // バス降下: ジャンプキーで降下（設定で変えられる。デフォルト Space）。
        if (scr === "bus" && keys.has(settingsRef.current.keys.jump)) {
          try {
            dropPlayer(state);
          } catch {
            // エンジン班の実装待ち
          }
          setScreen("playing");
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
            } catch {
              // スナップショット適用の失敗は次フレームの最新分で回復する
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
            }
          }
        } else {
        try {
          updateGame(state, dt);
        } catch {
          // エンジン班の実装待ち
        }
        // 音イベントの取り出し（2026-11-25 音班 #11/#13）：
        // エンジンが排出した音を毎フレーム再生する。位置付きの音は
        // プレイヤーからの距離で減衰・左右パンする。同一フレームの
        // hit/headshot/damage は1回にまとめる（散弾のペレット分が重ならないように）。
        try {
          const soundEvents = drainSoundEvents(state);
          if (soundEvents.length > 0) {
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
                state.player.pos,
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
              // 音の可視化（1902 #9）：足音・銃声・宝箱・ストーム警告を方向アイコン化。
              // 自分の位置（1m以内）の音は出さない。
              const distToPlayer = Math.hypot(
                ev.pos.x - state.player.pos.x,
                ev.pos.z - state.player.pos.z,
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
            const def = getEmoteById(b.emote.id);
            if (!def || !def.music) continue;
            const sp = spatialParams(b.pos, state.player.pos, yawRef.current);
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
                  startBotEmoteMusic(b.id, def.music, sp.volume, sp.pan);
                }
              } catch {
                // 無音で続行
              }
            } else {
              const lastPlayed = botEmoteOneShotPlayedRef.current.get(b.id);
              if (lastPlayed !== b.emote.startedAt) {
                botEmoteOneShotPlayedRef.current.set(b.id, b.emote.startedAt);
                try {
                  playSound(def.music, { volume: sp.volume, pan: sp.pan });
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
            : nearestDancingBot(state, 12, true);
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
      const spectateTarget = !state.player.alive ? aliveAllies(state)[0] ?? null : null;
      const focusFighter = spectateTarget ?? state.player;
      // キャラ
      const fighters: FighterState[] = [state.player, ...state.bots];
      const seen = new Set<string>();
      const drawDist = QUALITY_SETTINGS[qualityRef.current].drawDistance;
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
        entry.group.position.set(f.pos.x, f.pos.y, f.pos.z);
        // モデルの正面は +Z（武器側）。+Math.PI なしだとカメラ側を向いて後ろ歩きに見える。
        entry.group.rotation.y = f.yaw + Math.PI;
        entry.group.visible = true;
        // 歩行アニメ（腕・脚を振る）
        const swing = speed > 0.5 ? Math.sin(now / 90) * 0.55 : 0;
        entry.armL.rotation.x = swing;
        entry.armR.rotation.x = -swing;
        entry.legL.rotation.x = -swing;
        entry.legR.rotation.x = swing;
        entry.glider.visible = f.gliding;
        // コントレイル（0502 #2）：降下中はグライダーの後方に軌跡を引く。
        // f.gliding はスカイダイビング中も true（エンジンが落下時に立てる）。
        // 描画はワールド座標の THREE.Line（頂点カラーで先細りにフェード）。
        {
          const c = entry.contrail;
          if (c) {
            // ロッカー装備の変更を反映する（プレイヤーのみ毎フレーム確認）。
            if (f.id === state.player.id) {
              try {
                const cur = getEquippedContrail();
                if (cur && c.def?.id !== cur.id) c.def = cur;
              } catch {
                // 装備が読めなければ今の軌跡のまま
              }
            }
            c.tick += 1;
            if (f.alive && f.gliding) {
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
        // 武器を持っているスロットなら銃、空きスロットならツルハシを表示する。
        const hasWeapon = f.slots[f.currentSlot] != null;
        entry.weapon.visible = !f.gliding && hasWeapon;
        entry.pickaxe.visible = !f.gliding && !hasWeapon;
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
        const activeEmoteForFighter =
          f.id === state.player.id ? activeEmoteRef.current : (f.emote ?? null);
        const playerEmote = activeEmoteForFighter;
        const emoteDef = playerEmote ? getEmoteById(playerEmote.id) : undefined;
        const emoteT = playerEmote ? (now - playerEmote.startedAt) / 1000 : 0;
        // ループしないボットのエモートは 2 秒でポーズを止める（期限切れ）。
        const botEmoteExpired =
          f.id !== state.player.id &&
          emoteDef !== undefined &&
          !emoteDef.loop &&
          emoteT > EMOTE_ONE_SHOT_SECONDS;
        if (playerEmote && emoteDef && !botEmoteExpired) {
          const pose = emotePose(emoteDef.motion, emoteT);
          entry.armL.rotation.x = pose.armLx;
          entry.armL.rotation.z = pose.armLz;
          entry.armR.rotation.x = pose.armRx;
          entry.armR.rotation.z = pose.armRz;
          entry.legL.rotation.x = 0;
          entry.legR.rotation.x = 0;
          entry.group.position.y = f.pos.y + pose.bodyY;
          entry.group.rotation.x = pose.bodyRotX;
          entry.group.rotation.z = pose.bodyRotZ;
          entry.group.rotation.y = f.yaw + Math.PI + pose.spinY;
        } else {
          entry.armL.rotation.z = 0;
          entry.armR.rotation.z = 0;
          entry.group.rotation.x = 0;
          entry.group.rotation.z = 0;
        }
        // 足音（2026-11-25 音班 #12・1902 #5）：地上を歩く・走るたびに
        // 2.2m ごとに鳴らす。プレイヤーは常に、ボットは 25m 以内だけ。
        // 床材（木・石・鉄・土）で音色が変わり、上下階（2m以上の高低差）で
        // 音量が下がる。ボットの足音は可視化アイコンにもなる（#9）。
        if (f.alive && f.grounded && !f.gliding && speed > 0.5) {
          const acc = footstepAccRef.current;
          const nextAcc = (acc.get(f.id) ?? 0) + speed * dt;
          if (nextAcc >= 2.2) {
            acc.set(f.id, nextAcc - 2.2);
            const isPlayer = f.id === state.player.id;
            const stepName = footstepSoundForSurface(footstepSurfaceAt(state, f));
            // 上下階：2m以上の高低差で音量を下げる（上 0.8倍・下 0.7倍）。
            const dy = f.pos.y - state.player.pos.y;
            const heightVol = dy > 2 ? 0.8 : dy < -2 ? 0.7 : 1;
            if (isPlayer) {
              try {
                playSound(stepName, { volume: 0.6 });
              } catch {
                // 無音で続行
              }
            } else {
              const d = Math.hypot(
                f.pos.x - state.player.pos.x,
                f.pos.z - state.player.pos.z,
              );
              if (d <= 25) {
                const sp = spatialParams(f.pos, state.player.pos, yawRef.current, 25);
                if (sp.volume > 0.05) {
                  try {
                    // 味方ボットの足音は敵の半分（1502 #3・公式V.1.10）。
                    // ソロでは isTeammate が常に false のため倍率 1 で変わらない。
                    // 可視化アイコン（pushVisualSound）は従来通り出す。
                    playSound(stepName, {
                      volume:
                        sp.volume *
                        0.6 *
                        heightVol *
                        footstepVolumeMult(isTeammate(f, state.player)),
                      pan: sp.pan,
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
        // エディットで穴が開いた壁は、描き直しの対象（開きタイルが変わったら作り直す）。
        const editKey = piece.type === "wall" ? pieceEditTiles(piece).join(",") : "";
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
          const mat = new THREE.MeshLambertMaterial({ color: matColor, transparent: true, opacity: 0.92 });
          if (editKey !== "") {
            // エディットした壁の描画（0702 #4）。
            // タイル指定がある壁は 3x3 の残りタイルで描く（開けたタイルだけ穴）。
            // 旧 boolean のみの壁（editTiles 未設定・edited=true）は従来通り
            // 中央の穴（wallHoleSegments）で描く。
            const group = new THREE.Group();
            const segs = piece.editTiles !== undefined ? wallTileSegments(pieceEditTiles(piece)) : wallHoleSegments();
            for (const seg of segs) {
              const sub = new THREE.Mesh(new THREE.BoxGeometry(seg.w, seg.h, seg.d), mat);
              sub.position.set(seg.dx, seg.dy, seg.dz);
              group.add(sub);
            }
            // 壁の向きに合わせて回転させる（タイルの左右をエンジンと一致させる）。
            group.rotation.y = piece.facing ?? 0;
            mesh = group;
          } else {
            mesh = new THREE.Mesh(
              new THREE.BoxGeometry(4, piece.type === "floor" || piece.type === "roof" ? 0.3 : 4, 4),
              mat,
            );
          }
          ctx.scene.add(mesh);
          ctx.pieceMeshes.set(piece.id, mesh);
          ctx.pieceEdited.set(piece.id, editKey);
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

      // 建築ゴースト（1502項目11）：建築モードで配置先セルに半透明表示。
      // 置ける場所は緑、置けない場所（素材不足・重なり・範囲外）は赤。
      if (ctx.ghostMesh) {
        const gp = state.player;
        const showGhost =
          gp.alive && gp.buildMode && state.mode !== "zeroBuild" &&
          (scr === "playing" || scr === "bus");
        ctx.ghostMesh.visible = showGhost;
        if (showGhost) {
          const target = pieceTarget(state, gp, gp.selectedPiece);
          const ok = canPlacePiece(state, gp, gp.selectedPiece);
          const ghost = ctx.ghostMesh;
          ghost.scale.set(1, gp.selectedPiece === "floor" || gp.selectedPiece === "roof" ? 0.3 / 4 : 1, 1);
          ghost.position.set(
            target.gx * 4,
            state.world.heightAt(target.gx * 4, target.gz * 4) + target.level * 4 + 2,
            target.gz * 4,
          );
          const gm = (ghost as InstanceType<ThreeModule["Mesh"]>).material as InstanceType<ThreeModule["MeshBasicMaterial"]>;
          gm.color.set(ok ? 0x4caf50 : 0xe53935);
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
      // 未開封の宝箱があれば、環境音（ハム音）として同じ音を 3 秒に 1 回だけ鳴らす
      // （新規音源は作らない。既存の宝箱サウンドを流用。設計書項目2）。
      const newlyOpenedChests: Chest[] = [];
      let nearestChestDist = Infinity;
      for (const chest of state.chests) {
        if (chest.opened) {
          if (!openedChestIdsRef.current.has(chest.id)) {
            openedChestIdsRef.current.add(chest.id);
            newlyOpenedChests.push(chest);
          }
        } else {
          const d = Math.hypot(chest.pos.x - state.player.pos.x, chest.pos.z - state.player.pos.z);
          if (d < nearestChestDist) nearestChestDist = d;
        }
      }
      if (newlyOpenedChests.length > 0) {
        // 宝箱の開封音（1902 #8）：開封した宝箱ごとに位置付きで鳴らす。
        // 60mで無音になる距離減衰＋パン付き。遠くのボットの開封は小さく聞こえる。
        // 一度に3個まで（同フレームの大量開封で重ならないように）。
        for (const chest of newlyOpenedChests.slice(0, 3)) {
          try {
            const sp = spatialParams(chest.pos, state.player.pos, yawRef.current, 60);
            if (sp.volume > 0.02) {
              playSound("chest", { volume: sp.volume, pan: sp.pan });
              pushVisualSound("chest", chest.pos);
            }
          } catch { /* 音班の実装待ちでも続行 */ }
        }
      } else if (nearestChestDist <= CHEST_HUM_RANGE && now - lastChestHumAtRef.current > 3000) {
        lastChestHumAtRef.current = now;
        // 宝箱の接近音は専用の低いハム音（#15。開封音の流用をやめた）。
        // 近いほど大きく聞こえる（15m で無音）。
        try {
          playSound("chest-hum", {
            volume: Math.max(0, 1 - nearestChestDist / CHEST_HUM_RANGE),
          });
        } catch { /* 音班の実装待ちでも続行 */ }
      }

      // グライダーの風切り音（#8・1902 #4/#6）：プレイヤーがグライダー中は
      // ループを鳴らし、ダイブ（下向き）ほど大きくする。グライダー無しで
      // 速く落下中（vy < -12）も落下速度に応じた風音を鳴らす。着地したら止める。
      // ボットのグライダー中は、最も近い1人だけ 0.9秒に1回、距離減衰付きの
      // 風音（1回分）を鳴らす。ストーム内の風音（#14）：プレイヤーが
      // ストーム円の外にいるときだけ鳴らす。
      try {
        const playerFallingFast =
          !state.player.gliding &&
          !state.player.grounded &&
          state.player.alive &&
          state.player.vy < -12;
        if (state.player.gliding) {
          startGliderWind();
          setGliderWindLevel(pitchRef.current < -0.5 ? 1 : 0.6);
        } else if (playerFallingFast) {
          startGliderWind();
          setGliderWindLevel(Math.min(1, Math.abs(state.player.vy) / 25));
        } else {
          stopGliderWind();
        }
        if (now - lastBotGliderWindAtRef.current > 900) {
          let nearestBot: FighterState | null = null;
          let nearestBotD = 80;
          for (const b of state.bots) {
            if (!b.alive || !b.gliding) continue;
            const d = Math.hypot(
              b.pos.x - state.player.pos.x,
              b.pos.z - state.player.pos.z,
            );
            if (d < nearestBotD) {
              nearestBotD = d;
              nearestBot = b;
            }
          }
          if (nearestBot) {
            lastBotGliderWindAtRef.current = now;
            const sp = spatialParams(nearestBot.pos, state.player.pos, yawRef.current, 80);
            if (sp.volume > 0.05) {
              try {
                playSound("glider-wind", { volume: sp.volume * 0.8, pan: sp.pan });
              } catch {
                // 無音で続行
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
      } catch {
        // 音班の実装待ちでも続行
      }

      // ストーム円（ストームなしのモード＝クリエでは表示しない）。
      ctx.stormMesh.visible = state.storm.enabled;
      ctx.stormMesh.position.set(state.storm.center.x, 110, state.storm.center.z);
      ctx.stormMesh.scale.set(Math.max(1, state.storm.radius), 1, Math.max(1, state.storm.radius));
      // バス
      ctx.busGroup.visible = state.phase === "bus";
      if (state.phase === "bus") {
        ctx.busGroup.position.set(state.busPos.x, state.busPos.y + 40, state.busPos.z);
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
        if (mk && nowMs - mk.at < 60000) {
          ctx.markerMesh.visible = true;
          (ctx.markerMesh.material as InstanceType<ThreeModule["MeshLambertMaterial"]>).color.set(
            mk.danger ? 0xe53935 : 0xffd54f,
          );
          ctx.markerMesh.position.set(mk.x, mk.y + 1.2 + Math.sin(now / 300) * 0.2, mk.z);
          ctx.markerMesh.rotation.y = now / 600;
        } else {
          ctx.markerMesh.visible = false;
          if (mk && nowMs - mk.at >= 60000) markerRef.current = null;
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
      const cy = Math.cos(pitchRef.current);
      const sy = Math.sin(pitchRef.current);
      const dirX = Math.sin(yawRef.current) * cy;
      const dirZ = Math.cos(yawRef.current) * cy;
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

      // ADS中は FOV を狭める（見回り項目 (1)：BASE_FOV 70 → ADS_FOV 55 へ補間）。
      // スコープ付き武器の ADS 中はさらに SCOPE_FOV 20 まで狭める（0702 #5）。
      const targetFov = fovForWeapon(currentWeaponDef(state), aimingRef.current);
      if (Math.abs(ctx.camera.fov - targetFov) > 0.05) {
        ctx.camera.fov += (targetFov - ctx.camera.fov) * Math.min(1, dt * 12);
        ctx.camera.updateProjectionMatrix();
      }

      ctx.renderer.render(ctx.scene, ctx.camera);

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
          ammoReserve: cur ? state.player.ammo[weaponAmmoType(cur.defId)] ?? 0 : 0,
          materials: { ...state.player.materials },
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
          healingLeft: state.player.healingLeft,
          healingKind: state.player.healingKind,
          interactProgress: it ? it.progress : null,
          interactKind: it ? it.kind : null,
          nearChest: nearChest !== null,
          editing: state.player.editing ?? false,
          editingTile: state.player.editingTile ?? null,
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
          spreadNow: state.player.spreadNow ?? 0,
          scopedAiming: aimingRef.current && isScopedWeapon(currentWeaponDef(state)),
          yaw: state.player.yaw,
          playerPos: { ...state.player.pos },
          botDots: state.bots.map((b) => ({ x: b.pos.x, z: b.pos.z, alive: b.alive, ally: isTeammate(b, state.player) })),
          allies: getAllies(state).map((a) => ({ id: a.id, name: a.name, hp: a.hp, shield: a.shield, alive: a.alive, kills: a.kills, downed: a.downed ?? false })),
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
    const danger =
      settingsRef.current.markDangerWhenTargeting &&
      (aimingRef.current || padAimingRef.current);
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

  // ---- キーボード / マウス ----
  useEffect(() => {
    // キー／マウスボタンの押下をパルス等に変換する共通処理（1102 #11：
    // キーボードの e.code とマウスボタンの Mouse0〜4 を同じコードとして扱う）。
    // onKeyDown と onMouseDown の両方から呼ぶ。
    const pressCode = (code: string, repeat: boolean) => {
      const sk = settingsRef.current.keys;
      const pulses = pulsesRef.current;
      // エモート（2026-11-25 音班 #1/#2）：Bキーでホイールの開閉・
      // 再生中のエモートのキャンセル。試合中のみ（バス中は開かない）。
      if (code === sk.emote && !repeat) {
        if (screenRef.current !== "playing") return;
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
      if (code === sk.joinDance && !repeat) {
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
      if (code === sk.spray && !repeat) {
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
            const wheel =
              emoteWheelPageRef.current === 0 ? getEmoteWheel() : getFavoriteWheel();
            const id = wheel[n - 1];
            if (id) {
              closeEmoteWheel();
              startEmote(id);
            }
          } else if (n === 9) {
            // ミミック（1902 #2）：近くで踊っているボットのエモートをコピーする。
            const target = nearestDancingBot(stateRef.current, 15, false);
            if (target) {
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
      if (isCreative && code === sk.jump && !repeat) {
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
      if (code === sk.reload) pulses.reload = true;
      if (code === sk.buildMode && !repeat) { if (!isZeroBuild) pulses.toggleBuild = true; }
      if (code === sk.editBuild && !repeat && !isZeroBuild) pulses.toggleEdit = true;
      if (code === sk.heal && !repeat) pulses.useHeal = true;
      if (code === sk.harvest && !repeat) { if (!isZeroBuild) pulses.harvest = true; }
      // Eキータップで武器拾得（1502項目7）。E は宝箱の長押しインタラクトと
      // 共用だが、エンジン側の stepWeaponPickup は宝箱開封中（p.interact 有り）は
      // 拾わないため競合しない。タップ1回＝拾得1回（repeat は立てない）。
      if (code === sk.interact && !repeat) pulses.pickupWeapon = true;
      // Jキーで現在の武器をドロップ（1502項目8。既定キー。設定で変更可）。
      if (code === sk.dropWeapon && !repeat) pulses.dropWeapon = true;
      if (code === sk.cycleMaterial && !repeat && !isZeroBuild) {
        const i = MATERIAL_KEYS.indexOf(stateRef.current?.player.selectedMaterial ?? "wood");
        pulses.buildMaterial = MATERIAL_KEYS[(i + 1) % MATERIAL_KEYS.length];
      }
      if (code === sk.mute && !repeat) setMutedAll(!mutedRefValue());
      // オートラン（1102 #12）：=キーのトグル。Shiftを押さずに走り続ける。
      if (code === sk.autoRun && !repeat) autoRunRef.current = !autoRunRef.current;
      // しゃがみ（2102 #2）：トグル方式のときだけ押したフレームに crouchToggle を送る
      // （トグルはエンジン側）。ホールド方式（既定）はキーの押下状態を入力組立で読む。
      if (code === sk.crouch && !repeat && settingsRef.current.toggleCrouch) pulses.crouchToggle = true;
      // ダッシュトグル（0702 #3）：Toggle Sprint オン時は Shift の押下ごとに
      // ダッシュのオン／オフを反転させる（入力組立で resolveSprintInput が読む）。
      // オフ時は長押し方式のため何もしない。
      if (code === sk.sprint && !repeat && settingsRef.current.toggleSprint) {
        sprintToggleRef.current = !sprintToggleRef.current;
      }
      if (code.startsWith("Digit")) {
        const n = Number(code.slice(5));
        if (n >= 1 && n <= 6) {
          const p = stateRef.current?.player;
          if (p?.buildMode && n >= 1 && n <= 4) {
            pulses.buildPiece = PIECE_KEYS[n - 1];
          } else {
            // 6 = つるはし専用スロット（1102 #10）。
            pulses.slot = n;
          }
        }
      }
      if (code === sk.buildWall && !isZeroBuild) pulses.buildPiece = "wall";
      if (code === sk.buildFloor && !isZeroBuild) pulses.buildPiece = "floor";
      // 飛行中は Cキーが下降のため、階段の選択はしない（着地後にまた選べる）。
      const isFlyingNow =
        isCreative && stateRef.current ? isFlying(stateRef.current.player) : false;
      if (code === sk.buildStair && !isZeroBuild && !isFlyingNow) pulses.buildPiece = "stair";
      if (code === sk.buildRoof && !isZeroBuild) pulses.buildPiece = "roof";
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const scr = screenRef.current;
      if (scr === "lobby" || scr === "victory" || scr === "defeat") return;
      // 全体マップが開いている間はゲーム操作を止める（2026-11-26 Team C）。
      // Mキー／Esc での「閉じる」は FortniteMapOverlay 側が capture で
      // 受けて止めるため、ここには他のキーの無効化だけを書く。
      if (fullMapOpenRef.current) return;
      // 全体マップを開く（Mキー。試合中のみ。ミュートは KeyO に移行済み）。
      if (e.code === "KeyM" && (scr === "playing" || scr === "bus") && !e.repeat) {
        setFullMapOpenBoth(true);
        return;
      }
      // 操作方法ヒントの再表示（2026-11-26 Team A）。Hキーは既定では回復キー
      // のため、回復に割り当てられていない場合だけヒント再表示に使う。
      if (e.code === "KeyH" && settingsRef.current.keys.heal !== "KeyH" && (scr === "playing" || scr === "bus") && !e.repeat) {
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
      if (e.code === sk.pause && e.code !== "Escape") {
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
      const { x: dx, y: dy } = clampMouseDelta(e.movementX, e.movementY);
      // 感度・反転は設定から読む（見回り項目 (10)）。ADS中は ADS感度倍率を掛ける。
      // スコープ付き武器の ADS 中はスコープ感度倍率を使う（0702 #6）。
      // 写像は fortniteSettings.ts の mouseLookDelta（完全リニア・マウス加速なし）。
      const s = settingsRef.current;
      const scopedNow = isScopedWeapon(currentWeaponDef(stateRef.current));
      const { yawDelta, pitchDelta } = mouseLookDelta(
        s,
        aimingRef.current,
        scopedNow,
        dx,
        dy,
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
      if (scr !== "playing" && scr !== "bus") return;
      // エモートホイールが開いている間はゲームへのクリックを無効化する
      // （ホイールのボタン操作を優先する）。
      if (emoteWheelOpenRef.current) return;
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
      // 右クリック：エディット中はリセット（1102 #14）。ADS にはならない。
      // 照準（2102 #2）：トグル方式なら押すごとに反転、ホールド方式（既定）なら押下中だけ。
      if (e.button === 2) {
        const st = stateRef.current;
        const p = st?.player;
        if (st && p?.editing && resetEdit(st, p)) return;
        if (settingsRef.current.toggleTargeting) {
          aimingRef.current = !aimingRef.current;
        } else {
          aimingRef.current = true;
        }
        return;
      }
      // 左クリック：エディット中は確定（0702 #4a）。建築・発射にはならない。
      if (e.button === 0) {
        const p = stateRef.current?.player;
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
      if (e.button !== 0) return;
      const p = stateRef.current?.player;
      if (p?.buildMode) {
        pulsesRef.current.placeBuild = true;
        // ターボ建築（2102 #1）：離すまで押し続けていることを覚える。
        buildHeldRef.current = true;
      } else {
        firingRef.current = true;
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      keysRef.current.delete(mouseButtonCode(e.button));
      if (e.button === 0) {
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
      // 右クリック離しで照準解除（見回り項目 (1)）。トグル方式（2102 #2）では離しても維持する。
      if (e.button === 2 && !settingsRef.current.toggleTargeting) aimingRef.current = false;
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
      const next = (((p.currentSlot + dir) % 6) + 6) % 6;
      pulsesRef.current.slot = next + 1;
    };
    const onLockChange = () => {
      const locked = document.pointerLockElement === mountRef.current;
      setPointerLocked(locked);
      if (locked) {
        // ロック取得時刻を記録（2026-11-26 マウスC。再ロック直後の
        // mousemove 暴走防止の基準）。取得失敗ヒントも解除する。
        lockAcquiredAtRef.current = performance.now();
        setLockFailed(false);
      }
      // ロックが外れたらポーズ（プレイ中・バス中のみ。結果画面では何もしない）。
      // エモートホイールを開くためのロック解除ではポーズしない
      // （ホイールを閉じるときにロックを取り直す）。インベントリも同じ扱い
      // （1502項目8。開くときにロックを外し、閉じるときに取り直す）。
      // オンライン 1v1 ではポーズしない（サーバーは回り続けるため、
      // ローカルだけ止めるとスナップショットがたまってズレる。Esc で
      // ロックが外れたらクリックで取り直す）。
      if (
        !locked &&
        (screenRef.current === "playing" || screenRef.current === "bus") &&
        !emoteWheelOpenRef.current &&
        !inventoryOpenRef.current &&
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

  // 操作方法ヒントの自動表示（2026-11-26 Team A）。試合開始（playing／bus）
  // で表示し、約6秒で自動で消える。ミニマップ描画は FortniteMapOverlay に移行。
  useEffect(() => {
    if (screen === "playing" || screen === "bus") {
      showHint();
    } else {
      setHintVisible(false);
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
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
  // 第1ホイール＝カスタム6枠＋ビルトイン＋さいきん、第2ホイール＝お気に入り8枠。
  const emoteWheelDefs: (EmoteDef | null)[] = emoteWheelOpen
    ? emoteWheelPage === 0
      ? getEmoteWheel().map((id) => getEmoteById(id) ?? null)
      : getFavoriteWheel().map((id) => (id ? (getEmoteById(id) ?? null) : null))
    : [];
  // ミミック対象（1902 #2）：ホイールを開いている間だけ、15m以内で踊るボット。
  const mimicTarget = emoteWheelOpen
    ? nearestDancingBot(stateRef.current, 15, false)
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
    const mag = Math.hypot(dx, dy) / max;
    // 上＝前（-dy が +moveZ）。端まで倒したらダッシュ（モバイルの走り）。
    touchMoveRef.current = { active: true, x: dx / max, z: -dy / max, sprint: mag > 0.92 };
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
    yawRef.current -= dx * 0.005 * s.sensX * (s.invertX ? -1 : 1);
    pitchRef.current = Math.max(
      -PITCH_LIMIT,
      Math.min(PITCH_LIMIT, pitchRef.current - dy * 0.005 * s.sensY * (s.invertY ? -1 : 1)),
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
            hKeyAvailable={settings.keys.heal !== "KeyH"}
            onShowHint={() => setLobbyHintVisible(true)}
            onHideHint={() => setLobbyHintVisible(false)}
          />
        </div>
      )}

      {/* ===== HUD（プレイ中・バス・ポーズ） ===== */}
      {inGame && (
        <div data-testid="fortnite-hud" style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 4 }}>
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
                <span data-testid="fortnite-alive-count">残り {hud.alive}人</span>
                <span data-testid="fortnite-kills">キル {hud.kills}</span>
                <span data-testid="fortnite-storm-timer">
                  ストーム {hud.stormState === "waiting" ? "縮小まで" : hud.stormState === "shrinking" ? "縮小中" : "終了"}{" "}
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
              オートラン ON（{keyLabel(settings.keys.autoRun)}でもう一度押すと解除）
            </div>
          )}
          {padConnected && (
            <div data-testid="fortnite-pad-hud" style={{ position: "absolute", top: 100, left: "50%", transform: "translateX(-50%)", background: "rgba(0,0,0,0.6)", color: "#90caf9", borderRadius: 8, padding: "4px 12px", fontSize: 13 }}>
              コントローラー接続中
            </div>
          )}

          {/* キルフィード（右上） */}
          {/* フルスクリーン切替（右上隅。キルフィードと被らないようキルフィードは下へずらす）。
              ポインターロック中は押すとロックが外れる（通常動作）。 */}
          <FullscreenButton
            isFullscreen={isFullscreen}
            isSupported={isSupported}
            onToggle={toggle}
            style={{ position: "absolute", right: 12, top: 10, zIndex: 5, pointerEvents: "auto" }}
          />
          <div data-testid="fortnite-killfeed" style={{ position: "absolute", top: 54, right: 12, display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-end", fontSize: 12, color: "#fff" }}>
            {hud.killFeed.map((k, i) => (
              <div key={`${k.at}-${i}`} style={{ background: "rgba(0,0,0,0.55)", borderRadius: 6, padding: "3px 8px" }}>
                {k.killer} が {k.victim} を倒した（{k.weaponName}）
              </div>
            ))}
          </div>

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
              💃 {joinPrompt.botName}が踊っています — {keyLabel(settings.keys.joinDance)}キーで一緒に踊る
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
                    opacity: Math.max(0.25, 1 - age / 2500),
                    pointerEvents: "none",
                    zIndex: 6,
                  }}
                >
                  {VISUAL_SOUND_ICONS[v.kind]}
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
          {/* クロスヘア（中央。実効拡散に連動。2026-11-26 C班 #6） */}
          {!hud.buildMode && !hud.scopedAiming &&
            (() => {
              const gap = crosshairGapPx(hud.spreadNow ?? 0);
              const size = Math.round(gap * 2 + 14);
              const c = size / 2;
              return (
                <div data-testid="fortnite-crosshair" style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)", width: size, height: size }}>
                  <div style={{ position: "absolute", left: c - 1, top: 0, width: 2, height: 6, background: "#fff", boxShadow: "0 0 2px #000" }} />
                  <div style={{ position: "absolute", left: c - 1, bottom: 0, width: 2, height: 6, background: "#fff", boxShadow: "0 0 2px #000" }} />
                  <div style={{ position: "absolute", top: c - 1, left: 0, width: 6, height: 2, background: "#fff", boxShadow: "0 0 2px #000" }} />
                  <div style={{ position: "absolute", top: c - 1, right: 0, width: 6, height: 2, background: "#fff", boxShadow: "0 0 2px #000" }} />
                </div>
              );
            })()}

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
              {keyLabel(settings.keys.interact)}長押しで{hud.nearChestSecret ? "✨ 隠し宝箱" : hud.nearChestRare ? "レア宝箱" : "宝箱"}を開ける
            </div>
          )}

          {/* ドアの近くでのEキー表示（0702 #8）。宝箱プロンプトと重ならないよう bottom 195 */}
          {screen === "playing" && hud.nearDoor && !hud.nearChest && hud.interactKind !== "chest" && (
            <div data-testid="fortnite-door-prompt" style={{ position: "absolute", left: "50%", bottom: 195, transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "8px 16px", fontSize: 14, textAlign: "center" }}>
              {keyLabel(settings.keys.interact)}でドアを{hud.nearDoor.open ? "閉じる" : "開く"}
            </div>
          )}

          {/* 近くの武器のEキー拾得表示（1502項目7）。宝箱の表示を優先する */}
          {screen === "playing" && hud.nearWeapon && !hud.nearChest && hud.interactKind !== "chest" && (
            <div data-testid="fortnite-weapon-prompt" style={{ position: "absolute", left: "50%", bottom: 150, transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "8px 16px", fontSize: 14, textAlign: "center" }}>
              {keyLabel(settings.keys.interact)}で武器を拾う（{keyLabel(settings.keys.dropWeapon)}で今の武器を落とす）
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
              {keyLabel(settings.keys.interact)}長押しで味方を蘇生する
            </div>
          )}

          {/* リブートバンの近くでのEキー表示（カード所持時のみ。蘇生プロンプトと重ならないよう bottom 240） */}
          {screen === "playing" && hud.nearVan && hud.interactKind !== "reboot" && (
            <div data-testid="fortnite-reboot-prompt" style={{ position: "absolute", left: "50%", bottom: 240, transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "8px 16px", fontSize: 14, textAlign: "center" }}>
              {keyLabel(settings.keys.interact)}長押しでリブートする（カード {hud.rebootCards.length}枚）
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
          <div style={{ position: "absolute", left: 12, bottom: 12, width: 240, display: "flex", flexDirection: "column", gap: 5 }}>
            <div data-testid="fortnite-stamina-bar" style={{ height: 8, background: "rgba(0,0,0,0.6)", borderRadius: 8, overflow: "hidden", border: "1px solid rgba(255,255,255,0.35)" }}>
              <div style={{ width: `${Math.max(0, Math.min(100, hud.stamina))}%`, height: "100%", background: "#ffd54f" }} />
            </div>
            <div style={{ fontSize: 12, color: "#fff", textShadow: "0 1px 2px #000" }}>
              スタミナ {Math.ceil(hud.stamina)}{hud.crouching ? " ／ しゃがみ中" : ""}{hud.sliding ? " ／ スライド中" : ""}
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
            <div style={{ fontSize: 12, color: "#fff", textShadow: "0 1px 2px #000" }}>体力 {Math.ceil(hud.hp)}</div>
            <div data-testid="fortnite-shield-bar" style={{ height: 12, background: "rgba(0,0,0,0.6)", borderRadius: 8, overflow: "hidden", border: "1px solid rgba(255,255,255,0.35)" }}>
              <div style={{ width: `${Math.max(0, Math.min(100, hud.shield))}%`, height: "100%", background: "#2196f3" }} />
            </div>
            <div style={{ fontSize: 12, color: "#fff", textShadow: "0 1px 2px #000" }}>シールド {Math.ceil(hud.shield)}</div>
            {hud.healingLeft > 0 && (
              <div style={{ fontSize: 12, color: "#a5d6a7", textShadow: "0 1px 2px #000" }}>
                回復中… {hud.healingKind}（残り {hud.healingLeft.toFixed(1)}秒）
              </div>
            )}
          </div>

          {/* 観戦バナー（プレイヤー死亡後に味方が生存中） */}
          {hud.spectating && (
            <div data-testid="fortnite-spectate-banner" style={{ position: "absolute", left: "50%", top: 48, transform: "translateX(-50%)", background: "rgba(0,0,0,0.7)", color: "#fff", borderRadius: 10, padding: "8px 18px", fontSize: 15, fontWeight: 700, textAlign: "center", border: "1px solid #22c55e" }}>
              味方が戦っています（観戦中）{hud.spectateName ? ` — ${hud.spectateName}の視点` : ""}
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
          <div style={{ position: "absolute", left: 264, bottom: 12, fontSize: 13, color: "#fff", textShadow: "0 1px 2px #000", lineHeight: 1.7 }}>
            <div data-testid="fortnite-ammo">
              弾薬 {currentWeapon ? `${currentWeapon.ammoInMag} / ${hud.ammoReserve}` : "—"}
            </div>
            {/* 素材表示はゼロビルドでは隠す（素材が存在しないため）。 */}
            {hud.mode !== "zeroBuild" && (
              <div data-testid="fortnite-materials">
                木 {hud.materials.wood} / レンガ {hud.materials.brick} / 鉄 {hud.materials.metal}
              </div>
            )}
          </div>

          {/* 武器スロット5つ＋つるはし専用スロット（右下・ミニマップの上） */}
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
                <span>{i === 0 ? "⛏" : `${i + 1}`}</span>
                <span>{disp ? disp.name : i === 0 ? "つるはし" : "—"}</span>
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

          {/* ミニマップ＋全体マップ（2026-11-26 Team C）。描画は FortniteMapOverlay 内の drawFortniteMap。 */}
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
              } satisfies FortniteMapData}
              open={fullMapOpen}
              onOpenChange={setFullMapOpenBoth}
              minimapSize={200}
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

          {/* 建築モード表示 */}
          {hud.buildMode && (
            <div data-testid="fortnite-build-mode" style={{ position: "absolute", left: "50%", bottom: 90, transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "8px 16px", fontSize: 14, textAlign: "center" }}>
              建築モード： {PIECE_LABELS[hud.selectedPiece]}（{MATERIAL_LABELS[hud.selectedMaterial]}） — {keyLabel(settings.keys.buildWall)} 壁 / {keyLabel(settings.keys.buildFloor)} 床 / {keyLabel(settings.keys.buildStair)} 階段 / {keyLabel(settings.keys.buildRoof)} 屋根 / {keyLabel(settings.keys.cycleMaterial)} 素材切替 / {keyLabel(settings.keys.editBuild)} エディット / クリックで設置
              {hud.mode === "creative" ? " / Delete 狙ったピースを削除" : ""}
              {hud.editing ? ` / エディット中：左クリックで確定（${hud.editingTile !== null ? ["左上", "上中央", "右上", "左中央", "中央", "右中央", "左下", "下中央", "右下"][hud.editingTile] : "狙いなし"}） / 右クリックでリセット` : ""}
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
            hKeyAvailable={settings.keys.heal !== "KeyH"}
            onShowHint={showHint}
            onHideHint={() => setHintVisible(false)}
          />

          {/* バス降下中の表示 */}
          {screen === "bus" && (
            <div data-testid="fortnite-bus-screen" style={{ position: "absolute", left: "50%", top: "38%", transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 12, padding: "14px 26px", fontSize: 20, fontWeight: 800, textAlign: "center" }}>
              バトルバス飛行中…<br />
              <span style={{ fontSize: 15, fontWeight: 600 }}>{keyLabel(settings.keys.jump)}キーで降下（グライダー展開）</span>
              {!pointerLocked && !touchMode && (
                <div style={{ fontSize: 13, fontWeight: 400, marginTop: 6 }}>
                  {lockFailed
                    ? "マウス視点の取得に失敗しました。少し待ってから画面をクリックしてください"
                    : "画面をクリックするとマウス視点になります"}
                </div>
              )}
            </div>
          )}

          {/* マウス視点が外れているときの再ロック案内（2026-11-26 マウスC）。
              オンライン 1v1 では Esc でロックが外れてもポーズしないため、
              playing 中にロック無しになることがある。その場合ここで案内する。
              エモートホイール／インベントリを開いている間は意図的に外している
              ので出さない。pointerEvents:none でクリックを邪魔しない
              （クリック自体が onMouseDown の再ロックになる）。 */}
          {screen === "playing" && !pointerLocked && !touchMode && !emoteWheelOpen && !inventoryOpen && (
            <div
              data-testid="fortnite-relock-hint"
              style={{ position: "absolute", left: "50%", top: "24%", transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "10px 18px", fontSize: 15, fontWeight: 700, textAlign: "center", pointerEvents: "none" }}
            >
              {lockFailed
                ? "マウス視点の取得に失敗しました。少し待ってから画面をクリックしてください"
                : "画面をクリックするとマウス視点になります"}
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
          {/* 発射（長押し） */}
          <div
            data-testid="fortnite-touch-fire"
            onTouchStart={(e) => { e.stopPropagation(); firingRef.current = true; }}
            onTouchEnd={(e) => { e.stopPropagation(); firingRef.current = false; }}
            onTouchCancel={(e) => { e.stopPropagation(); firingRef.current = false; }}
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
          {/* 照準（2102 #2。トグル方式はタップで反転、ホールド方式は押している間だけ） */}
          <div
            data-testid="fortnite-touch-aim"
            onTouchStart={(e) => { e.stopPropagation(); if (settings.toggleTargeting) aimingRef.current = !aimingRef.current; else aimingRef.current = true; }}
            onTouchEnd={(e) => { e.stopPropagation(); if (!settings.toggleTargeting) aimingRef.current = false; }}
            onTouchCancel={(e) => { e.stopPropagation(); if (!settings.toggleTargeting) aimingRef.current = false; }}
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
        </div>
      )}

      {/* ===== エモートホイール（Bキー。#1/#2） ===== */}
      {screen === "playing" && emoteWheelOpen && (
        <div
          data-testid="fortnite-emote-wheel"
          style={{ position: "absolute", inset: 0, zIndex: 8, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.45)", pointerEvents: "auto" }}
        >
          <div style={{ background: "#14202e", borderRadius: 16, border: "1px solid rgba(255,255,255,0.3)", padding: 18, width: "min(460px, 92%)" }}>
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
              {emoteWheelPage === 0
                ? "トラバーサルエモート（ダンスパーティー・フロスダンス）は踊りながら移動できます。枠の内容はロッカーで変えられます。"
                : "お気に入り（ロッカーで★を付けたエモート）だけが並びます。空き枠はロッカーで★を付けて埋められます。"}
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
                    border: "1px solid rgba(255,255,255,0.35)",
                    background: "rgba(255,255,255,0.08)",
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
                          ? "（さいきん）"
                          : def?.traversal
                            ? "（トラバーサル）"
                            : ""
                      : "（お気に入り）"}
                  </span>
                </button>
              ))}
            </div>
            <button
              type="button"
              data-testid="fortnite-emote-mimic"
              disabled={!mimicTarget}
              onClick={() => {
                if (!mimicTarget) return;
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
            スロットを1回クリックで選択、もう1回クリックで2つのスロットを入れ替えます。「ドロップ」でその武器を地面に落とせます（{keyLabel(settings.keys.dropWeapon)}キーでも今の武器を落とせます）。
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
          </div>
          <div style={{ fontSize: 12, color: "rgba(255,255,255,0.75)", marginTop: 10 }}>
            つるはしは6キーでいつでも持ち替えられます（専用スロット）。
          </div>
        </div>
      )}

      {screen === "paused" && (
        <div data-testid="fortnite-pause" style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14, background: "rgba(0,0,0,0.72)", color: "#fff", zIndex: 6 }}>
          <div style={{ fontSize: 30, fontWeight: 900 }}>ポーズ</div>
          <button onClick={resumeGame} style={{ fontSize: 17, fontWeight: 700, padding: "10px 30px", borderRadius: 999, border: "none", background: "#ffd54f", color: "#222", cursor: "pointer" }}>
            再開する
          </button>
          <button onClick={() => setMutedAll(!muted)} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}>
            音量： {muted ? "ミュート中" : "オン"}（{keyLabel(settings.keys.mute)}キーでも切替）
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
          <button onClick={quitToTitle} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}>
            ロビーに戻る（終了）
          </button>
        </div>
      )}

      {/* ===== クリエ：島の設定・保存パネル（My Island・簡易版） ===== */}
      {screen === "paused" && creativePanelOpen && modeRef.current === "creative" && (
        <div
          data-testid="fortnite-creative-panel"
          style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", gap: 12, background: "rgba(0,0,0,0.85)", color: "#fff", zIndex: 7, overflowY: "auto", padding: "20px 16px" }}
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
          style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14, background: "rgba(0,0,0,0.85)", color: "#fff", zIndex: 8 }}
        >
          <div style={{ fontSize: 22, fontWeight: 900 }}>保存していない変更があります</div>
          <div style={{ fontSize: 15 }}>このままロビーに戻ると、保存していない変更は消えます。</div>
          <button onClick={() => { setCreativeExitConfirm(false); setCreativePanelOpen(true); }} style={{ fontSize: 16, fontWeight: 700, padding: "10px 30px", borderRadius: 999, border: "none", background: "#ffd54f", color: "#222", cursor: "pointer" }}>
            保存パネルを開く
          </button>
          <button onClick={quitToTitleForce} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}>
            保存せずに出る
          </button>
          <button onClick={() => setCreativeExitConfirm(false)} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}>
            キャンセル
          </button>
        </div>
      )}

      {/* ===== ビクトリーロイヤル ===== */}
      {screen === "victory" && (
        <div data-testid="fortnite-victory" style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, background: "linear-gradient(160deg, #8a6d00 0%, #3b2f00 70%)", color: "#fff", zIndex: 6, textAlign: "center" }}>
          <div style={{ fontSize: 52, fontWeight: 900, color: "#ffd54f", textShadow: "0 4px 0 rgba(0,0,0,0.5)" }}>{endStats.duelScore ? "デュエル勝利！" : "#1 Victory Royale"}</div>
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
      )}

      {/* ===== 敗北画面 ===== */}
      {screen === "defeat" && (
        <div data-testid="fortnite-defeat" style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, background: "rgba(10,10,20,0.92)", color: "#fff", zIndex: 6, textAlign: "center" }}>
          <div style={{ fontSize: 40, fontWeight: 900 }}>{endStats.duelScore ? "デュエル敗北…" : "敗北…"}</div>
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
          <button onClick={quitToTitle} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}>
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
