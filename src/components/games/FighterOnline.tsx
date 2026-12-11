// スマッシュ対戦 オンラインの UI。
// ロジックはサーバー権威: 入力だけを送り、サーバーからのスナップショット
// (30Hz) をそのまま Canvas に描画する。判定はサーバー側。
// - ロビー: 対戦を作る / コードで参加する / ?fighter=<code> で自動参加
// - 待機中: コードと招待リンク、DM での招待
// - 対戦中: キーボード (A/D 移動・Space ジャンプ・W 上・S 下・J 攻撃・K 必殺・L シールド) + タッチボタン
"use client";
import { useEffect, useRef, useState } from "react";
import { getSocket, reconnectSocket } from "@/lib/socket";
import {
  STAGES, attackDefOf, createMatch as createLocalMatch, damageColor, getMoveDef, getStage, stepMatch,
  type AttackKind, type FighterInput, type MatchState, type StageBalloon, type StageDef, type StagePlatform,
} from "@/lib/fighterEngine";
// O-PREDICT: クライアント予測（オンライン神改善ラウンドA班・2026-11-25）。
import { estimatePredictTick, mergePredictedFighter, recordPredictInput, simulatePredicted, FIGHTER_PREDICT_MAX_TICKS, type PredictInputRecord } from "@/lib/fighterPredict";
import { CHARACTER_LIST, CHAR_SERIES, getCharacter, type CharacterId, type CharPalette, type HitEffect } from "@/lib/fighterCharacters";
import { ALL_BGM_SONGS, getIllitPlayerState, notifyIllitBgmChanged, setIllitBgmSong } from "@/lib/illitBgm";
import { interpAttackPose, interpStatePose, interpThrowPose, THROW_RELEASE_F } from "@/lib/fighterKeyframes";
import { FighterRenderer3D, poseHeightFactor, drawZoomBurst, type Fighter3DInput } from "@/lib/fighterRenderer3d";
import { fighterGradeFilter, fighterGroundShadowAlpha } from "@/lib/fighterGrade";
import { FighterQualityScaler, loadFighterLowPower, saveFighterLowPower } from "@/lib/fighterPerf";
import {
  ARENA_CANNED_MESSAGES, ARENA_ROTATION_LABELS, ARENA_ROTATION_OPTIONS, ARENA_TYPE_LABELS, ARENA_TYPE_OPTIONS, ARENA_BGM_OPTIONS, arenaBgmLabel, arenaTypeHasGate, sanitizeArenaBgm, adoptArenaMatch, buildStageWishes, cancelQuickplay, createArena, createMatch, fetchMyRatings, FIGHTER_REPORT_REASONS, fighterSpectatorNames, getArenaInfo, getMatchId, getMySlot, getSpectatorCount, isSocketConnected, joinArenaByCode, joinArenaQueue, joinMatch, joinQuickplay, kickFromArena,
  leaveArenaQueue, leaveMatch, leaveSpectate, listArenas, onArenaJoinedRing, onArenaLeftRing, onArenaMatchVoided, onArenaMessage, onArenaQueueBlocked, onArenaRotation, onArenaRulesChanged, onArenaUpdate, onCpuReturn, onCpuTakeover, onDelay, onDesync, onEnd, onError, onKicked, onLobby, onNetStats, onOpponentDisconnected, onOpponentLeft, onOpponentReconnected, onRoomClosed, onSpecState, onSyncStall,
  onPaused, onPauseRejected, onQuickplayRemoved, onQuickplayStatus, onRematchDeclined, onRematchRequest, onResumed, onResync, onStart, onState, recoverMatch, reportPlayer, requestPause, requestRematch, requestResume,
  requestShareStock, respondRematch, sendArenaMessage, sendFighterReady, sendInput, setCoopActive, setCoopInput, fetchMatchReplayInputs, queryPenaltyGate, setFighterScreenActive, spectateMatch, startArenaMatch, updateArenaRules,
  onFighterReadyWait, onFighterReadyDone, uploadFighterReplay, fetchSharedReplayList, fetchSharedReplayById, deleteSharedReplay,
  joinArenaVoice, leaveArenaVoice, onArenaVoicePeers, onArenaVoiceStream, setArenaVoiceMuted,
  requestRandomSpecReplay, sendSpecPredict, finishSpecReplay,
  currentOnlineTourneyKind, ONLINE_TOURNEY_RULES, ONLINE_TOURNEY_EVENT_RULES,
  type FighterAck, type FighterArenaInfo, type FighterArenaJoinedRingInfo, type FighterArenaLeftRingInfo, type FighterArenaListEntry, type FighterArenaLogEntry, type FighterArenaMessageInfo, type FighterArenaQueueBlockedInfo, type FighterArenaQueueEntry, type FighterArenaRotation, type FighterArenaRotationInfo, type FighterArenaRules, type FighterArenaRulesChangedInfo, type FighterArenaType, type FighterArenaUpdate, type FighterArenaVoicePeer, type FighterCpuTakeoverInfo, type FighterDelayInfo, type FighterEndInfo, type FighterLobbyInfo, type FighterNetStats,
  type FighterPauseInfo, type FighterPauseRejectedInfo, type FighterQuickplayStatus, type FighterRatingEntry, type FighterRematchOptions, type FighterResumeInfo, type FighterRoomClosedInfo, type FighterSpectatorFighter, type FighterSpectatorSnapshot, type FighterStageForm, type FighterStageMode, type FighterStartInfo, type FighterSyncStallInfo,
  type FighterReadyWaitInfo, type FighterReplayConfig, type FighterReportReason, type FighterSharedReplayEntry,
  loadFighterRulesets,
  type FighterRuleset,
} from "@/lib/fighterNet";
import { getFighterFrameLoadState, loadFighterFramesForChars, registerFighterFrameSink } from "@/lib/fighterFrameLoader";
import { FighterVsGate } from "@/lib/fighterVsGate";
import { FighterVsScreen, type FighterVsLoadProgress, type FighterVsPlayer } from "./FighterVsScreen";
import { advanceInputReplay, createInputReplayPlayer, createReplayCamera, isValidInputReplayData, normalizeInputReplayData, panReplayCamera, resetReplayCamera, seekInputReplay, zoomReplayCamera, REPLAY_CAMERA_PAN_STEP, REPLAY_CAMERA_ZOOM_STEP, type InputReplayData, type InputReplayFrame, type InputReplayPlayer, type ReplayCamera } from "@/lib/fighterInputReplay";
import { loadFighterKeyConfig } from "@/lib/fighterKeyConfig";
import { applyCStickDir, applyKeyboardCStickInput, clonePadMapping, DEFAULT_PAD_MAPPING, firstPad, firstPressedPadButton, loadPadMapping, PAD_ACTIONS, PAD_BUTTON_NAMES, readPadInput, rumbleGamepad, savePadMapping, type CStickState, type PadAction, type PadMapping } from "@/lib/gamepad";
import { dismissBanner } from "@/lib/bannerBus";
import TopBannerCenter from "@/components/TopBannerCenter";
import FullscreenCallBar from "@/components/FullscreenCallBar";
import { Dices, Keyboard, Maximize, Minimize, X } from "lucide-react";
import { playFighterSfx, isFighterMuted, setFighterMuted, ensureFighterAudio, type FighterSfxKind } from "@/lib/fighterSounds";
import { loadKoStars, recordMatchKoStars, koStarsShown } from "@/lib/fighterKoStars";
import { playCharSfx } from "@/lib/fighterCharSounds";

type Phase = "lobby" | "waiting" | "vs" | "fight" | "result" | "replay" | "input-replay";

const STAGE_W = 1280;
const STAGE_H = 720;
// V-1706-16-R: 終点の開始星雲は読み込みごとにランダム (本家は開始する星雲が
// 毎回異なる)。モジュール読み込み時に一度だけ決める (0/30/60 秒オフセット)。
const FINAL_NEBULA_START = Math.floor(Math.random() * 3) * 30;
// P1/P2 の識別色。本家と同じ配色 (SmashWiki「8-Player Smash」: P1 赤・P2 青・P3 黄・P4 緑)。
const COLORS = ["#ff2222", "#2266ff", "#ffd60a", "#2ecc40", "#ff7f00", "#33ccff", "#ff6eb4", "#a020f0"];
// V-0906-12: ポート色は P1 赤・P2 青・P3 黄・P4 緑・P5 橙・P6 水色・P7 ピンク・P8 紫 (本家 SmashWiki「Shield」)。


// S-CTL1: タップジャンプ・スティック感度 (本家のコントローラー設定)。既定は
// タップジャンプ ON・感度中。localStorage に保存する (ローカル側と共通のキー)。
const CTL_SETTINGS_KEY = "fighterControlSettings.v1";
type CtlSettings = { tapJump: boolean; stickSensitivity: number; abSmash: boolean; rumble: boolean };
function loadCtlSettings(): CtlSettings {
  if (typeof window === "undefined") return { tapJump: true, stickSensitivity: 1, abSmash: false, rumble: true };
  try {
    const raw = window.localStorage.getItem(CTL_SETTINGS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<CtlSettings>;
      return {
        tapJump: typeof p.tapJump === "boolean" ? p.tapJump : true,
        stickSensitivity: p.stickSensitivity === 0.5 || p.stickSensitivity === 1 || p.stickSensitivity === 1.5 ? p.stickSensitivity : 1,
        abSmash: typeof p.abSmash === "boolean" ? p.abSmash : false,
        rumble: typeof p.rumble === "boolean" ? p.rumble : true,
      };
    }
  } catch { /* 読み込み失敗は既定値 */ }
  return { tapJump: true, stickSensitivity: 1, abSmash: false, rumble: true };
}
function saveCtlSettings(s: CtlSettings): void {
  try { window.localStorage.setItem(CTL_SETTINGS_KEY, JSON.stringify(s)); } catch { /* 保存失敗は無視 */ }
}
function ControlSettingsSection({ tapJump, stickSensitivity, abSmash, rumble, onChange }: {
  tapJump: boolean; stickSensitivity: number; abSmash: boolean; rumble: boolean; onChange: (s: CtlSettings) => void;
}) {
  return (
    <div className="mt-3 rounded-2xl border border-white/20 bg-white/5 p-4 text-sm space-y-2">
      <div className="text-base font-black text-white">コントローラー設定</div>
      <label className="flex items-center gap-2 font-bold text-white">
        <input type="checkbox" className="h-5 w-5 shrink-0 accent-amber-400" checked={tapJump} onChange={(e) => onChange({ tapJump: e.target.checked, stickSensitivity, abSmash, rumble })} />
        タップジャンプ (上入力でジャンプ)
      </label>
      <label className="flex items-center gap-2 font-bold text-white">
        <input type="checkbox" className="h-5 w-5 shrink-0 accent-amber-400" checked={abSmash} onChange={(e) => onChange({ tapJump, stickSensitivity, abSmash: e.target.checked, rumble })} />
        A+Bスマッシュ (A+B同時押しでスマッシュが出る。本家は既定OFF)
      </label>
      <label className="flex items-center gap-2 font-bold text-white">
        <input type="checkbox" className="h-5 w-5 shrink-0 accent-amber-400" checked={rumble} onChange={(e) => onChange({ tapJump, stickSensitivity, abSmash, rumble: e.target.checked })} />
        振動 (ランブル。ゲームパッドが被弾時などに振動する。本家は既定ON)
      </label>
      <div className="mt-2 flex items-center gap-2">
        <span className="font-bold text-white">スティック感度</span>
        {([0.5, 1, 1.5] as const).map((v) => (
          <button key={v} type="button" aria-pressed={stickSensitivity === v} onClick={() => onChange({ tapJump, stickSensitivity: v, abSmash, rumble })}
            className={`rounded-full px-3 py-1.5 text-sm font-bold ${stickSensitivity === v ? "bg-sky-500 text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white hover:bg-white/20"}`}>
            {v === 0.5 ? "低" : v === 1 ? "中" : "高"}
          </button>
        ))}
      </div>
      <div className="text-sm leading-relaxed text-white/90">感度はスマッシュ入力 (はじき+攻撃) の判定窓に影響します。低 5F/3F・中 6F/4F・高 7F/5F。</div>
    </div>
  );
}

// DRAWP-T1 (重さ改善 2026-11-27): getStage は STAGES の線形探索。描画パスから
// 毎フレーム複数回呼ばれるため、単一エントリで覚える (STAGES は実行時に変わらない)。
let stageDefCacheId = "";
let stageDefCache: StageDef | null = null;
function getStageCached(id: string): StageDef {
  if (id !== stageDefCacheId || !stageDefCache) { stageDefCacheId = id; stageDefCache = getStage(id); }
  return stageDefCache;
}

// ---- フルスクリーン (両ファイルで同一) ----
function useFullscreen(wrapRef: { current: HTMLDivElement | null }): { isFullscreen: boolean; toggleFullscreen: () => void } {
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement != null);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = () => {
    if (typeof document === "undefined") return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else if (wrapRef.current) {
      void wrapRef.current.requestFullscreen().catch(() => {});
    }
  };
  return { isFullscreen, toggleFullscreen };
}
function FullscreenButton({ isFullscreen, onToggle, className }: { isFullscreen: boolean; onToggle: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={isFullscreen ? "全画面を終了" : "全画面表示"}
      title={isFullscreen ? "全画面を終了" : "全画面表示"}
      className={className ?? "inline-flex shrink-0 items-center gap-1 rounded-full bg-white/10 px-3 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95"}
    >
      {isFullscreen ? <Minimize size={14} /> : <Maximize size={14} />}
      {isFullscreen ? "全画面終了" : "全画面"}
    </button>
  );
}

// ---- コントローラー設定 UI (両ファイルで同一) ----
function PadConfigSection({ padName, mapping, rebindAction, onRebind, onReset }: {
  padName: string | null;
  mapping: PadMapping;
  rebindAction: PadAction | null;
  onRebind: (a: PadAction | null) => void;
  onReset: () => void;
}) {
  return (
    <div className="mt-3 space-y-2 rounded-2xl border border-white/20 bg-white/5 p-4">
      <div className="text-base font-black text-white">コントローラー</div>
      <p className="text-sm leading-relaxed text-white/85">
        {padName ? `接続中：${padName}` : "コントローラーは未接続です。つなぐとここに名前が出ます。"}
      </p>
      <div className="space-y-1">
        {PAD_ACTIONS.map((a) => {
          const isMove = a.id === "move";
          const btns = isMove
            ? (a.fixed ?? "")
            : mapping[a.id as PadAction].map((i) => PAD_BUTTON_NAMES[i] ?? `${i}番`).join(" / ");
          const listening = !isMove && rebindAction === a.id;
          return (
            <div key={a.id} className="flex items-center gap-2 text-sm">
              <span className="w-16 shrink-0 font-bold text-white">{a.label}</span>
              <span className="min-w-0 flex-1 truncate text-white/85">{listening ? "ボタンを押してください…" : btns}</span>
              {isMove ? (
                <span className="text-sm font-bold text-white/85">固定</span>
              ) : listening ? (
                <button type="button" onClick={() => onRebind(null)} className="shrink-0 rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20">キャンセル</button>
              ) : (
                <button type="button" onClick={() => onRebind(a.id as PadAction)} className="shrink-0 rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20">変更</button>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onReset} className="rounded-full bg-white/10 px-3 py-1.5 text-sm font-bold text-white hover:bg-white/20">デフォルトに戻す</button>
        <span className="text-sm text-white/85">割り当てはこの端末に保存されます。移動は左スティック / 十字キー固定です。</span>
      </div>
    </div>
  );
}

// ---- 動き (アニメーション) ----
// エンジンの状態 (vx / 接地 / 攻撃 / シールド / 被弾等) から、その瞬間のポーズを
// 数値で決める。描画だけの話で、判定や勝敗には一切影響しない。両ファイルで同一。
// 歩行の位相は移動距離 (f.x) から取る: 止まれば足も止まり、速く動けば足も速く回る。
// 単位は drawCharacter のキャラ座標 (身長 66)。Online 側は u = dh / 66 で換算する。
type FighterPose = "idle" | "attack" | "shield" | "dizzy" | "ledge" | "taunt" | "crouch";

type FighterAnim = {
  /** 歩行サイクルの位相 (ラジアン)。0=前足が前、π=後ろ足が前 */
  walkPhase: number;
  /** 歩行の振幅 0..1 (0=静止、1=全力疾走) */
  walkAmp: number;
  /** 体の前傾 (ラジアン。+ が前傾) */
  lean: number;
  /** 上下の揺れ (キャラ座標 px。呼吸・被弾の震え・待機の上下) */
  bobY: number;
  /** 縦の伸縮 (1=通常。>1=伸びる、<1=潰れる) */
  scaleY: number;
  /** 横の伸縮 (scaleY と逆方向に少し膨らむ/細る) */
  scaleX: number;
  /** 前足の前後オフセット (px、+が前) と持ち上げ (px) */
  legFwdX: number; legFwdLift: number;
  /** 後ろ足の前後オフセットと持ち上げ */
  legBackX: number; legBackLift: number;
  /** 前腕の伸び (0=通常、1=前にいっぱい、負=後ろに引く) */
  armReach: number;
  /** 前腕の上下 (-1=下、0=水平、1=上) */
  armUp: number;
  /** 後ろ腕の伸び */
  armBackReach: number;
  /** 後ろ腕の上下 (-1=下、0=水平、1=上)。両腕を上げるポーズ (DK の拍手・ボウザーの頭突き等) に使う */
  armBackUp: number;
  /** しゃがみ量 0..1 */
  crouch: number;
  /** 攻撃の段階 (ため・振り・後隙)。攻撃中でなければ null */
  attackPhase: "windup" | "active" | "recovery" | null;
  /** 走行度 0..1 (0=歩行速度以下、1=全力疾走)。歩幅・前傾・腕振りの強さに使う */
  runFrac: number;
  /** 吹っ飛びの回転 (ラジアン)。タンブル中は 360°回転角 (弱い吹っ飛びでは往復の揺れ)。描画で lean に加算する */
  tumble: number;
  /** ロール中の体の回転 (ラジアン)。V-2706-NEW37: カービィの側転で 0→±2π に進む。描画で lean・tumble に加算する */
  rollRot: number;
  /** スマッシュのため量 0..1 (離した技の charge / ため中の経過) */
  charge: number;
  /** シールドブレイクの星 0..1 (描画で頭上に星を出す) */
  stars: number;
  /** 瞬き 0..1 (1=目を閉じている)。約 3.7 秒ごとに 0.12 秒 */
  blink: number;
};

const IDLE_ANIM: FighterAnim = {
  walkPhase: 0, walkAmp: 0, lean: 0, bobY: 0, scaleY: 1, scaleX: 1,
  legFwdX: 0, legFwdLift: 0, legBackX: 0, legBackLift: 0,
  armReach: 0, armUp: 0, armBackReach: 0, armBackUp: 0, crouch: 0, attackPhase: null,
  runFrac: 0, tumble: 0, rollRot: 0, charge: 0, stars: 0, blink: 0,
};


/** DK のつかみ運び (カーゴ) 中かどうか。engine の cargoCarry フラグがあればそれを、
    なければ「DK がつかんだまま移動・空中に出ていること」で判定する。 */
function isCargoCarrying(f: MatchState["fighters"][number]): boolean {
  if (f.charId !== "donkeyKong" || f.grabbing == null) return false;
  const flag = (f as unknown as { cargoCarry?: boolean }).cargoCarry;
  if (flag === true) return true;
  // フォールバック (engine の算出式と同じ): つかんだまま移動・空中・ジャンプスクワット中
  return Math.abs(f.vx) > 30 || !f.grounded || f.jumpSquat > 0;
}

/** 背負われている側から見たカーゴ運搬中の DK を返す。運搬中でなければ null。 */
function cargoGrabberOf(f: MatchState["fighters"][number], other?: MatchState["fighters"][number] | null): MatchState["fighters"][number] | null {
  if (f.grabbedBy == null || !other) return null;
  if (other.id !== f.grabbedBy || other.charId !== "donkeyKong") return null;
  if (other.grabbing !== f.id) return null;
  return isCargoCarrying(other) ? other : null;
}

/** DK のつかみ運びで背負われた側を描く。DK の肩の位置に横たえ、頭を DK の
    向いている方向へ向ける (描画だけ。位置・判定はエンジンが決める)。 */
function drawCargoVictim(ctx: Ctx, f: MatchState["fighters"][number], g: MatchState["fighters"][number], t: number, playerColor: string) {
  const gx = g.x + g.w / 2;
  const gy = g.y + g.h * 0.15; // 肩の高さ
  const limp: FighterAnim = {
    ...IDLE_ANIM,
    bobY: Math.sin(t * 3) * 1,
    legFwdLift: 4, legBackLift: 6, // 足はだらんと垂れる
    armReach: 0.2, armUp: -0.4, armBackReach: 0.2,
  };
  ctx.save();
  ctx.translate(gx, gy);
  ctx.rotate(g.facing * 1.25); // 体を横たえる (頭は DK の向いている方向)
  ctx.shadowColor = "rgba(0,0,0,0.65)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 5;
  drawCharacter(ctx, f.charId, 0, 0, f.h, f.facing, t, "idle", limp);
  ctx.restore();
  // 背負われている目印: 肩の位置に小さなリング
  ctx.save();
  ctx.globalAlpha = 0.9;
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = playerColor;
  ctx.beginPath();
  ctx.ellipse(gx, gy, f.w * 0.62, f.h * 0.5, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/** フットストゥールの跳ね返り時間 (秒)。engine が f.footstoolT に入れる
    (0 = なし)。engine 側がまだ持たない場合もキャストで読む (cargoCarry と同じ流儀)。 */
function footstoolTime(f: MatchState["fighters"][number]): number {
  return (f as unknown as { footstoolT?: number }).footstoolT ?? 0;
}

/** フットストゥールされた側かどうか。engine が victim 側フィールドを出せば
    それを使い、なければ「踏んだ側の footstoolT > 0 かつ上下に重なっていること」
    で判定する (描画だけ。位置・判定はエンジンが決める)。 */
function isFootstooled(f: MatchState["fighters"][number], other?: MatchState["fighters"][number] | null): boolean {
  if (!other) return false;
  if (footstoolTime(other) <= 0) return false;
  const cxF = f.x + f.w / 2, cxO = other.x + other.w / 2;
  if (Math.abs(cxF - cxO) > (f.w + other.w) / 2) return false;
  const feetO = other.y + other.h; // 踏んだ側の足元
  const headF = f.y; // 踏まれた側の頭
  return feetO >= headF - 120 && feetO <= headF + f.h * 0.6;
}
/** 受け身の種類 (engine の f.techKind)。旧 "roll" (1種類) と新 "rollFwd" /
    "rollBack" の両方を読む。"roll" のときは f.dodge.back (後ろに転がる受け身)
    で前転・後転を区別する。task A が "rollFwd"/"rollBack" を出す前でも描ける。 */
type TechKind = "inplace" | "roll" | "rollFwd" | "rollBack" | "wall" | "ceiling" | null;
function techKindOf(f: MatchState["fighters"][number]): TechKind {
  const k = (f as unknown as { techKind?: TechKind }).techKind ?? null;
  if (k === "rollFwd" || k === "rollBack") return k;
  if (k === "roll") {
    if (f.dodge && f.dodge.kind === "roll") return f.dodge.back ? "rollBack" : "rollFwd";
    return "roll";
  }
  return k;
}

/** 起き上がり攻撃の残り時間 (秒)。engine が出すフィールド名は未確定のため
    候補を順に読む (getupAttackT / getupT / getupAttack)。attack.kind が
    "getupAttack" の場合も起き上がり攻撃として扱う (描画だけ)。 */
function getupAttackTime(f: MatchState["fighters"][number]): number {
  const u = f as unknown as { getupAttackT?: number; getupT?: number; getupAttack?: number | boolean };
  if (typeof u.getupAttackT === "number") return u.getupAttackT;
  if (typeof u.getupT === "number") return u.getupT;
  if (typeof u.getupAttack === "number") return u.getupAttack;
  if (u.getupAttack === true) return 1;
  if (f.attack && (f.attack.kind as string) === "getupAttack") return 1;
  return 0;
}

/** スーパーアーマー中かどうか。engine が f.armor に { damageThreshold, activeF,
    endF } を入れる (監査 §14-3)。フィールドが存在する間はアーマー有効として
    白い輪郭を出す。真偽値で来た場合も読む。 */
function armorActive(f: MatchState["fighters"][number]): boolean {
  const a = (f as unknown as { armor?: { damageThreshold?: number; activeF?: number; endF?: number } | boolean | null }).armor;
  return a != null && a !== false;
}

/** コマンド投げ中かどうか。engine が f.commandGrab に { target, carryT, throwT }
    を入れる (監査 §14-4)。target は掴まれた相手の fighter id。 */
function commandGrabOf(f: MatchState["fighters"][number]): { target?: number; carryT?: number; throwT?: number } | null {
  const cg = (f as unknown as { commandGrab?: { target?: number; carryT?: number; throwT?: number } | null }).commandGrab;
  return cg ?? null;
}

/** コマンド投げで掴まれている側から見た投げ手。運搬中でなければ null。 */
function commandGrabberOf(f: MatchState["fighters"][number], other?: MatchState["fighters"][number] | null): MatchState["fighters"][number] | null {
  if (!other) return null;
  const cg = commandGrabOf(other);
  if (!cg || cg.target !== f.id) return null;
  return other;
}

/** コマンド投げで掴まれた側を描く。投げ手の頭上に持ち上げて描く
    (フライングスラムの持ち上げ・ダークダイブの運び・ヘブンズドア)。
    カーゴと同じく描画だけ。位置・判定はエンジンが決める。 */
function drawCommandGrabVictim(ctx: Ctx, f: MatchState["fighters"][number], g: MatchState["fighters"][number], t: number, playerColor: string) {
  const gx = g.x + g.w / 2;
  const gy = g.y - f.h * 0.35; // 頭上
  const limp: FighterAnim = {
    ...IDLE_ANIM,
    bobY: Math.sin(t * 3) * 1,
    legFwdLift: 6, legBackLift: 8, // 足はだらんと垂れる
    armReach: 0.2, armUp: -0.5, armBackReach: 0.2,
  };
  ctx.save();
  ctx.translate(gx, gy);
  ctx.rotate(g.facing * 0.5); // 少し傾けて持ち上げる
  ctx.shadowColor = "rgba(0,0,0,0.65)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 5;
  drawCharacter(ctx, f.charId, 0, 0, f.h, f.facing, t, "idle", limp);
  ctx.restore();
  // 掴まれている目印: 頭上の位置に小さなリング
  ctx.save();
  ctx.globalAlpha = 0.9;
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = playerColor;
  ctx.beginPath();
  ctx.ellipse(gx, gy, f.w * 0.62, f.h * 0.5, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/** カズヤの怒り (レイジ) 中かどうか。engine が f.rage に true を入れる
    (監査 §14-9: 100% 以上で発動)。 */
function isRaging(f: MatchState["fighters"][number]): boolean {
  return (f as unknown as { rage?: boolean }).rage === true;
}

/** V-H26: ポートレートの目の発光。パリィ成功直後 or 必殺技のチャージ完了
    (DK ジャイアントパンチ / サムス チャージショット)。スマッシュの溜めは
    t >= 1.0 で自動発射されるためフルチャージの発光は 1 ティックの瞬きになる。
    FS-NEW4: 切りふだ待機中 (fsStandby) も対象 (本家: 待機中は目が黄色に光る)。 */
function eyeGlowFor(f: MatchState["fighters"][number]): boolean {
  const g = f as unknown as { parryFlash?: number; punchCharge?: number; samusCharge?: number; smashCharge?: { t: number } | null };
  return (g.parryFlash ?? 0) > 0 || (g.punchCharge ?? 0) >= 1 || (g.samusCharge ?? 0) >= 1 || (g.smashCharge?.t ?? 0) >= 0.99 || f.fsStandby;
}

/** V-H21: メーター裏判定。HUD はキャンバス下のため、画面下端 120px 以内を
    「メーター裏」とみなす近似。チップは左右半分ずつなので、画面 x がその
    チップの半分に入っているキャラを対象にする (どちらのファイターでもよい)。
    カメラの合成ズーム (KO ズーム等) は含まない近似。 */
function fighterBehindMeter(f: MatchState["fighters"][number], cam: { x: number; y: number; scale: number }, half: "left" | "right"): boolean {
  const sx = (f.x + f.w / 2 - cam.x) * cam.scale + STAGE_W / 2;
  const sy = (f.y + f.h - cam.y) * cam.scale + STAGE_H / 2;
  const inHalf = half === "left" ? sx < STAGE_W / 2 : sx >= STAGE_W / 2;
  return inHalf && sy > STAGE_H - 120;
}

/** V-1706-NEW10: ダメージメーターの小数点 (本家 Damage meter: 一度でもダメージを
    受けると小数点セパレータが上にずれたままになる。ストックを失っても 0% に
    回復しても戻らない)。被弾済み (everDamaged) なら "." だけ上にずらして描く。 */
function DamageDigits({ value, everDamaged }: { value: number; everDamaged: boolean }) {
  return (<>{value.toFixed(1).split("").map((ch, di) => (
    <span key={di} className={ch === "." && everDamaged ? "fg-decimal-up" : undefined}>{ch}</span>
  ))}</>);
}

/** V-1706-NEW8: カズヤの投げの専用カメラアングル (本家 SmashWiki「Camera」:
    カズヤの投げの多くは鉄拳風の専用カメラアングルを使う。1v1 限定。
    3人以上では代替アングル = 通常カメラ。ステージが遮る場合も代替だが、
    xcord の 2D 描画ではステージがファイターを遮らないため、人数条件だけを見る)。
    投げモーション中 (throwAnim・非移行・非担ぎ) の投げ手と相手の中点に寄せ、
    密着時の最大ズーム 2.3 倍まで寄る。リリース後も actF までは相手を追う
    (throwAnim.victimId)。 */
function kazuyaThrowCamTarget(m: MatchState): { x: number; y: number; scale: number } | null {
  if (m.fighters.length !== 2) return null;
  const thrower = m.fighters.find((f) => f.charId === "kazuya" && f.throwAnim && !f.throwAnim.transition && !f.throwAnim.cargo);
  if (!thrower || !thrower.throwAnim) return null;
  const victimId = thrower.throwAnim.victimId ?? thrower.grabbing;
  const victim = victimId != null ? m.fighters.find((o) => o.id === victimId) : undefined;
  if (!victim) return null;
  return {
    x: (thrower.x + thrower.w / 2 + victim.x + victim.w / 2) / 2,
    y: (thrower.y + thrower.h / 2 + victim.y + victim.h / 2) / 2,
    scale: 2.3,
  };
}

/** V-2911-NEW189: カズヤのつかみ成立時の専用カメラアングル (本家 SmashWiki「Camera」:
    カズヤのつかみのほとんどは鉄拳風の特殊アングルを使う。1v1 限定)。
    つかみホールド中 (grabbing あり・throwAnim なし) の投げ手と相手の中点に寄せる。
    投げモーションに入ったら V-1706-NEW8 の投げカメラへ引き継ぐため、throwAnim
    がある間は null を返す。3人以上では代替アングル = 通常カメラ (null。
    V-1706-NEW8 と同じ扱い。ステージ遮蔽の判定は 2D 描画では遮らないため人数のみ)。
    ズームは投げ (2.3 倍) より控えめな 1.6 倍 (近似値。専用アングルの具体的な
    角度・構図は出典に詳細なし)。ローカル側と同一の実装。 */
function kazuyaGrabCamTarget(m: MatchState): { x: number; y: number; scale: number } | null {
  if (m.fighters.length !== 2) return null;
  const grabber = m.fighters.find((f) => f.charId === "kazuya" && f.grabbing != null && !f.throwAnim && f.respawn <= 0);
  if (!grabber) return null;
  const victim = m.fighters.find((o) => o.id === grabber.grabbing);
  if (!victim) return null;
  return {
    x: (grabber.x + grabber.w / 2 + victim.x + victim.w / 2) / 2,
    y: (grabber.y + grabber.h / 2 + victim.y + victim.h / 2) / 2,
    scale: 1.6,
  };
}

/** 多段ヒット技かどうか。engine が AttackDef に hits: [...] を持たせる
    (監査 §14-2)。hits が無ければ単発として扱う。 */
function isMultiHitAttack(f: MatchState["fighters"][number]): boolean {
  if (!f.attack) return false;
  const def = attackDefOf(f, f.attack.kind) as unknown as { hits?: unknown[] };
  return Array.isArray(def.hits) && def.hits.length > 1;
}


/** キャラ別 攻撃ポーズの値 (active 時のもの)。windup は 0.35 倍、recovery は
    0.5 倍で補間して使う。FighterAnim のフィールドと同じ意味。 */
type PoseVals = {
  armUp?: number; armReach?: number; armBackReach?: number; armBackUp?: number;
  legFwdX?: number; legFwdLift?: number; legBackX?: number; legBackLift?: number;
  lean?: number; crouch?: number; scaleY?: number; scaleX?: number; bobY?: number;
  /** 吹っ飛び回転の角度 (ラジアン)。クッパの下空中攻撃で上下逆さまにするのに使う。 */
  tumble?: number;
};

/** ポーズ表の値を amt 倍してアニメに上書きする (crouch は大きい方を残す)。 */
function applyAnimPose(a: FighterAnim, p: PoseVals, amt: number): void {
  if (p.armUp !== undefined) a.armUp = p.armUp * amt;
  if (p.armReach !== undefined) a.armReach = p.armReach * amt;
  if (p.armBackReach !== undefined) a.armBackReach = p.armBackReach * amt;
  if (p.armBackUp !== undefined) a.armBackUp = p.armBackUp * amt;
  if (p.legFwdX !== undefined) a.legFwdX = p.legFwdX * amt;
  if (p.legFwdLift !== undefined) a.legFwdLift = p.legFwdLift * amt;
  if (p.legBackX !== undefined) a.legBackX = p.legBackX * amt;
  if (p.legBackLift !== undefined) a.legBackLift = p.legBackLift * amt;
  if (p.lean !== undefined) a.lean = p.lean * amt;
  if (p.crouch !== undefined) a.crouch = Math.max(a.crouch, p.crouch * amt);
  if (p.scaleY !== undefined) a.scaleY = 1 + (p.scaleY - 1) * amt;
  if (p.scaleX !== undefined) a.scaleX = 1 + (p.scaleX - 1) * amt;
  if (p.bobY !== undefined) a.bobY = p.bobY * amt;
  if (p.tumble !== undefined) a.tumble = p.tumble * amt;
}

/** キャラ別 攻撃ポーズ表 (技 → キャラ → active 時のポーズ)。
    computeFighterAnim の汎用ブランチの後で上書きする。書いてない (キャラ, 技)
    は汎用ポーズのまま。DK のためパンチ (neutralB) は専用ブランチを残すため
    表に入れない。スマッシュは windup だけ汎用のためポーズを残す。 */
/** キャラ別 攻撃ポーズ表 (技 → キャラ → active 時のポーズ)。
    computeFighterAnim の汎用ブランチの後で上書きする。書いてない (キャラ, 技)
    は汎用ポーズのまま。DK のためパンチ (neutralB) は専用ブランチを残すため
    表に入れない。
    ポーズの値は SMASH_POSES_2026-11-15.md のトレース仕様 (構え→振り抜きの
    コマ分け) に合わせたもの。構えは ATTACK_POSES_WINDUP、2 段目は
    ATTACK_POSES_ACTIVE2 にある。未確認の細部は汎用の値で代用してある。 */
const ATTACK_POSES: Record<string, Record<string, PoseVals>> = {
  // 空上: 上に届くポーズ (トレース仕様通り)。
  uair: {
    mario: { armUp: 0.4, legFwdX: 8, legFwdLift: 16, legBackLift: 6, lean: -0.08, scaleY: 1.05 },
    link: { armUp: 1, armReach: 0.1, armBackUp: 0.3, legFwdLift: 4, legBackLift: 4, lean: -0.08, scaleY: 1.08 },
    pikachu: { armUp: 0.9, armBackUp: 0.6, legFwdLift: 8, lean: -0.12, scaleY: 1.05 },
    kirby: { armUp: 0.4, legFwdX: 6, legFwdLift: 20, lean: -0.18, scaleY: 1.04 },
    donkeyKong: { armUp: 0.7, armBackUp: 0.5, legFwdLift: 6, lean: -0.16, scaleY: 1.06 },
    fox: { armUp: 0.9, legFwdX: 6, legFwdLift: 16, lean: -0.16, scaleY: 1.06 },
    krool: { armUp: 1, armReach: 0.3, armBackUp: 0.4, legFwdLift: 8, lean: -0.1, scaleY: 1.06 },
    steve: { armUp: 1, armReach: 0.1, lean: -0.1, scaleY: 1.07 },
    kazuya: { armUp: 0.3, legFwdX: 6, legFwdLift: 18, lean: -0.12, scaleY: 1.06 },
    bowser: { armUp: 1, armReach: 0.2, legFwdLift: 4, lean: -0.08, scaleY: 1.06 },
    ganondorf: { armUp: 0.4, armBackUp: 0.4, legFwdX: 4, legFwdLift: 18, lean: -0.2, scaleY: 1.05 },
    falcon: { armUp: 0.2, legFwdX: 6, legFwdLift: 20, legBackLift: 2, lean: -0.08, scaleY: 1.04 },
    samus: { armUp: 0.3, legFwdX: 6, legFwdLift: 20, legBackLift: 2, lean: -0.1, scaleY: 1.04 },
    yoshi: { armUp: 0.2, armBackUp: 0.6, legFwdLift: 4, lean: -0.06, scaleY: 1.05 },
    marth: { armUp: 1, armReach: 0.2, armBackUp: 0.4, legFwdLift: 6, lean: -0.12, scaleY: 1.07 },
  },
  // 空N: 体を丸めて回る。
  nair: {
    mario: { armReach: -0.3, armBackReach: -0.3, legFwdX: 16, legFwdLift: 8, legBackX: -6, legBackLift: 4, lean: 0.12 },
    link: { armReach: -0.2, legFwdX: 16, legFwdLift: 8, lean: 0.12 },
    pikachu: { armReach: 0.5, armBackReach: 0.5, legFwdLift: 9, legBackLift: 9, lean: 0.06, scaleY: 0.94, scaleX: 1.08 },
    kirby: { armReach: 0.8, armBackReach: 0.8, legFwdLift: 10, legBackLift: 10, scaleY: 0.94, scaleX: 1.1 },
    donkeyKong: { armUp: 0.1, armReach: 1, armBackReach: 1, legFwdLift: 6, legBackLift: 6, lean: 0.05, scaleX: 1.08 },
    fox: { armReach: 0.2, legFwdX: 16, legFwdLift: 8, lean: 0.08 },
    krool: { armUp: 0.5, armReach: 0.8, armBackReach: 0.8, legFwdLift: 6, lean: 0.2, scaleX: 1.06 },
    steve: { armUp: -0.3, armReach: 1, lean: 0.1 },
    kazuya: { armUp: -0.4, armReach: 1, legFwdLift: 6, legBackLift: 6, lean: 0.14, crouch: 0.3 },
    bowser: { armReach: 1, armBackReach: 1, legFwdX: 12, legBackX: -12, lean: 0.05, scaleX: 1.08 },
    ganondorf: { armReach: 0.6, legBackX: -16, legBackLift: 8, lean: 0.1 },
    falcon: { armReach: 0.3, legFwdX: 16, legFwdLift: 8, lean: 0.12 },
    samus: { armReach: 0.3, legFwdX: 16, legFwdLift: 8, lean: 0.12 },
    yoshi: { armReach: 0.2, legFwdX: 20, legFwdLift: 6, legBackX: -8, lean: 0.14 },
    marth: { armUp: -0.1, armReach: 1, lean: 0.1 },
  },
  // 空前: 前に突き出す。
  fair: {
    mario: { armUp: -0.6, armReach: 1, legFwdX: 8, lean: 0.2 },
    link: { armUp: 0.3, armReach: 1, legFwdX: 6, lean: 0.14 },
    pikachu: { armUp: 0.1, armReach: 1, legFwdX: 12, legFwdLift: 6, lean: 0.16, scaleY: 0.97 },
    kirby: { armReach: 0.5, legFwdX: 18, legFwdLift: 8, lean: 0.12 },
    donkeyKong: { armUp: -0.7, armReach: 1, legFwdX: 6, lean: 0.2 },
    fox: { armReach: 0.4, legFwdX: 18, legFwdLift: 8, lean: 0.12 },
    krool: { armBackReach: 0.6, armBackUp: 0.3, legFwdX: 16, legFwdLift: 10, lean: 0.14 },
    steve: { armUp: -0.4, armReach: 1, lean: 0.16 },
    kazuya: { armBackReach: -0.5, legFwdX: 18, legFwdLift: 8, lean: 0.14 },
    bowser: { armUp: -0.5, armReach: 1, legFwdX: 6, lean: 0.16 },
    ganondorf: { armUp: -0.5, armReach: 1, legFwdX: 8, lean: 0.2 },
    falcon: { armUp: -0.4, armReach: -0.3, armBackReach: -0.3, legFwdX: 4, legFwdLift: 14, legBackX: -10, legBackLift: 2, lean: 0.06, scaleY: 0.98 },
    samus: { armUp: -0.3, armReach: 0.6, legFwdX: 14, legFwdLift: 8, lean: 0.16 },
    yoshi: { armUp: -0.2, armReach: -0.2, legFwdX: 8, legFwdLift: 4, lean: 0.24 },
    marth: { armUp: 0.2, armReach: 1, legFwdX: 6, lean: 0.16 },
  },
  // 空後: 後ろに蹴る・振る。
  bair: {
    mario: { armBackReach: 0.6, legBackX: -18, legBackLift: 8, lean: -0.12 },
    link: { armBackReach: 0.5, legBackX: -16, legBackLift: 8, lean: -0.1 },
    pikachu: { armBackReach: 0.5, legBackX: -18, legBackLift: 10, lean: -0.14, scaleY: 0.97, scaleX: 1.06 },
    kirby: { armBackReach: 0.5, legBackX: -18, legBackLift: 10, lean: -0.12 },
    donkeyKong: { armBackReach: 0.5, legBackX: -18, legBackLift: 8, lean: -0.12 },
    fox: { legBackX: -18, legBackLift: 8, lean: -0.08 },
    krool: { armBackReach: -1, armBackUp: 0.3, legBackX: -4, legBackLift: 4, lean: 0.18 },
    steve: { armUp: -0.4, armReach: 1, legBackX: -4, legBackLift: 4, lean: 0.14 },
    kazuya: { armBackReach: 0.5, legBackX: -18, legBackLift: 8, lean: 0.1 },
    bowser: { armBackReach: -0.3, legBackX: -18, legBackLift: 8, lean: -0.14, scaleY: 0.97 },
    ganondorf: { armBackReach: -1, armBackUp: 0.1, legBackX: -4, legBackLift: 4, lean: -0.14 },
    falcon: { armBackReach: 1, armBackUp: 0.1, legBackX: -6, lean: -0.12 },
    samus: { armBackReach: 0.4, legBackX: -20, legBackLift: 8, lean: -0.12 },
    yoshi: { armBackReach: 0.3, legBackX: -12, legBackLift: 6, lean: 0.02 },
    marth: { armBackReach: 0.8, armBackUp: 0.8, legBackX: -10, legBackLift: 6, lean: -0.1 },
  },
  // 空下: 下に踏み込む・突き刺す。
  dair: {
    mario: { armUp: -0.8, armReach: 1, legFwdX: 6, lean: 0.18, scaleY: 1.05 },
    link: { armUp: -1, armReach: 0.1, legFwdLift: -6, legBackLift: -6, lean: 0.1, scaleY: 1.08 },
    pikachu: { armUp: -0.7, legFwdLift: -8, lean: 0.14, scaleY: 1.05 },
    kirby: { legFwdX: 4, legFwdLift: -10, lean: 0.1, scaleY: 1.07 },
    donkeyKong: { armUp: 0.6, armReach: 0.5, armBackReach: 0.5, armBackUp: 0.6, legFwdX: 6, legFwdLift: -10, lean: 0.16, scaleY: 1.06 },
    fox: { legFwdX: 6, legFwdLift: -8, lean: 0.1, scaleY: 1.06 },
    krool: { armUp: 1, armBackUp: 0.6, legFwdX: 4, legFwdLift: -10, lean: 0.08, scaleY: 1.07 },
    steve: { armUp: -0.5, legFwdLift: -4, lean: 0.2, crouch: 0.6, scaleY: 1.03 },
    kazuya: { armUp: 0.2, legFwdX: 10, legFwdLift: -8, lean: 0.16, scaleY: 1.04 },
    bowser: { armUp: -0.4, legFwdLift: -6, lean: 0.15, scaleY: 0.95, scaleX: 1.06, tumble: Math.PI },
    ganondorf: { legFwdX: 8, legFwdLift: -10, legBackLift: -8, lean: 0.14, scaleY: 1.06 },
    falcon: { armUp: -0.4, legFwdX: 4, legFwdLift: -10, legBackLift: -10, lean: 0.1, scaleY: 1.05 },
    samus: { armUp: -0.4, armReach: 0.6, legFwdX: 4, legFwdLift: -12, lean: 0.12, scaleY: 1.06 },
    yoshi: { armUp: -0.3, legFwdX: 4, legFwdLift: -8, legBackLift: -4, lean: 0.08, scaleY: 1.04 },
    marth: { armUp: -0.8, armReach: 0.8, legFwdX: 4, legFwdLift: -6, lean: 0.14, scaleY: 1.06 },
  },
  // 横強: 前に突く・斬る。
  ftilt: {
    mario: { armReach: 1, armUp: 0.1, lean: 0.12 },
    link: { armReach: 1, armUp: 0.2, lean: 0.1 },
    pikachu: { armReach: 0.9, armUp: 0.1, legFwdX: 10, lean: 0.1 },
    kirby: { legFwdX: 16, legFwdLift: 6, armReach: 0.6, lean: 0.1 },
    donkeyKong: { armReach: 1, armUp: -0.2, lean: 0.14 },
    fox: { legFwdX: 16, legFwdLift: 6, armReach: 0.4, lean: 0.12 },
    krool: { armReach: 1, armUp: 0.1, lean: 0.12 },
    steve: { armReach: 1, armUp: 0.1, lean: 0.1 },
    kazuya: { armReach: 1, armUp: 0.1, lean: 0.12 },
    bowser: { armReach: 1, armUp: -0.1, lean: 0.14 },
    ganondorf: { armReach: 1, armUp: 0.1, lean: 0.12 },
  },
  // 上強: 上に突き上げる。
  utilt: {
    mario: { armUp: 1, armReach: 0.2, lean: -0.06 },
    link: { armUp: 1, armReach: 0.1, lean: -0.06 },
    pikachu: { armUp: 0.8, armReach: 0.2, lean: -0.12 },
    kirby: { legFwdLift: 16, legFwdX: 6, armUp: 0.4, lean: -0.06 },
    donkeyKong: { armUp: 1, armBackUp: 1, armReach: 0.2, lean: -0.06 },
    fox: { legFwdLift: 14, legFwdX: 6, armUp: 0.6, lean: -0.08 },
    krool: { armUp: 1, armReach: 0.4, lean: -0.08 },
    steve: { armUp: 1, armReach: 0.1, lean: -0.06 },
    kazuya: { legFwdLift: 12, legFwdX: 4, armUp: 0.7, lean: -0.08 },
    bowser: { armUp: 0.7, armBackUp: 0.7, lean: -0.14 },
    ganondorf: { armUp: 1, armReach: 0.2, lean: -0.08 },
  },
  // 下強: しゃがんで下を払う。
  dtilt: {
    mario: { crouch: 0.7, armReach: 0.8, armUp: -0.7 },
    link: { crouch: 0.6, armReach: 0.9, armUp: -0.5 },
    pikachu: { crouch: 0.7, legFwdX: 12, legFwdLift: 2, armReach: 0.5 },
    kirby: { crouch: 0.7, legFwdX: 14, legFwdLift: 2 },
    donkeyKong: { crouch: 0.7, armReach: 0.9, armUp: -0.6 },
    fox: { crouch: 0.6, legFwdX: 14, legFwdLift: 2 },
    krool: { crouch: 0.7, armReach: 0.9, armUp: -0.5 },
    steve: { crouch: 0.6, armReach: 0.9, armUp: -0.5 },
    kazuya: { crouch: 0.7, legFwdX: 12, legFwdLift: 2 },
    bowser: { crouch: 0.7, armReach: 0.9, armUp: -0.5 },
    ganondorf: { crouch: 0.7, armReach: 0.9, armUp: -0.5 },
  },
  // 弱 (トレース仕様通り)。
  jab: {
    mario: { armUp: 0.1, armReach: 1, lean: 0.1 },
    link: { armUp: -0.2, armReach: 1, lean: 0.12 },
    pikachu: { armUp: 0, armReach: 0.8, legFwdX: 6, lean: 0.14 },
    kirby: { armUp: 0.1, armReach: 0.8, legFwdX: 6, lean: 0.1 },
    donkeyKong: { armUp: -0.1, armReach: 1, lean: 0.14 },
    fox: { armUp: 0.1, armReach: 1, legFwdX: 6, lean: 0.12 },
    krool: { armUp: 0.1, armReach: 1, lean: 0.12 },
    steve: { armUp: 0.1, armReach: 1, lean: 0.1 },
    kazuya: { armUp: 0.15, armReach: 1, legFwdX: 8, legBackX: -8, lean: 0.14 },
    bowser: { armUp: 0.05, armReach: 1, lean: 0.12 },
    ganondorf: { armUp: 0.1, armReach: 1, lean: 0.08 },
    falcon: { armUp: 0.1, armReach: 1, lean: 0.1 },
    samus: { armUp: 0.1, armReach: 1, lean: 0.1 },
    yoshi: { armUp: 0, armReach: 0.3, legFwdX: 12, legFwdLift: 6, lean: 0.1 },
    marth: { armUp: -0.2, armReach: 1, lean: 0.12 },
  },
  // ダッシュ攻撃 (汎用と違うキャラだけ)。
  dash: {
    donkeyKong: { lean: 0.2, armReach: 1, crouch: 0.2, legFwdX: 8 },
    fox: { lean: 0.2, legFwdX: 14, legFwdLift: 6, armReach: 0.4 },
    kirby: { lean: 0.16, legFwdX: 14, legFwdLift: 6, scaleY: 0.96, scaleX: 1.06 },
  },
  // 横スマッシュ (振り抜きの姿勢)。
  fsmash: {
    mario: { armUp: 0, armReach: 1.1, legFwdX: 10, legFwdLift: 2, lean: 0.22 },
    link: { armUp: -0.2, armReach: 1.1, legFwdX: 8, lean: 0.2 },
    pikachu: { armUp: 0.2, armReach: 1, legFwdX: 10, lean: 0.2 },
    kirby: { armUp: 0.1, armReach: 0.4, legFwdX: 18, legFwdLift: 8, lean: 0.18 },
    donkeyKong: { armUp: 0.1, armReach: 1.1, armBackReach: 1.1, lean: 0.2 },
    fox: { armReach: 0.3, legFwdX: 18, legFwdLift: 10, lean: 0.18, scaleY: 1.04 },
    krool: { armUp: 0.15, armReach: 1.15, legFwdX: 14, legBackX: -10, lean: 0.24 },
    steve: { armUp: 0.1, armReach: 1.1, legFwdX: 8, legBackX: -4, lean: 0.16 },
    kazuya: { armUp: 0.1, armReach: 1.15, legFwdX: 16, legBackX: -10, lean: 0.26 },
    bowser: { armBackReach: -0.4, legFwdX: 16, legFwdLift: 8, legBackX: -8, legBackLift: 8, lean: -0.12 },
    ganondorf: { armUp: -0.8, armReach: 1.1, legFwdX: 10, lean: 0.26 },
    falcon: { armUp: -0.3, armReach: 1.2, legFwdX: 12, lean: 0.28 },
    samus: { armUp: -0.1, armReach: 1.15, legFwdX: 10, lean: 0.22 },
    yoshi: { armUp: -0.3, armReach: -0.2, armBackReach: -0.2, legFwdX: 12, lean: 0.26, scaleY: 0.97 },
    marth: { armUp: -0.3, armReach: 1.1, legFwdX: 10, lean: 0.24 },
  },
  // 上スマッシュ (トレース仕様通り)。
  usmash: {
    mario: { armUp: 1, armReach: 0.2, armBackUp: 0.3, lean: -0.14, scaleY: 1.06 },
    link: { armUp: 1, armReach: 0.3, armBackUp: 0.3, legFwdX: 4, legBackX: -4, lean: -0.06 },
    pikachu: { armUp: 0.6, legFwdLift: 12, legBackLift: 8, lean: -0.2, scaleY: 1.05 },
    kirby: { armUp: 0.3, legFwdX: 6, legFwdLift: 20, lean: -0.18, scaleY: 1.04 },
    donkeyKong: { armUp: 1, armReach: 0.2, armBackReach: 0.2, armBackUp: 1, lean: -0.14, scaleY: 1.06 },
    fox: { armUp: 0.3, legFwdX: 8, legFwdLift: 18, lean: -0.16, scaleY: 1.05 },
    krool: { armUp: 0.8, armBackUp: 0.5, legFwdLift: 10, lean: -0.2, scaleY: 1.05 },
    steve: { armUp: 1, armReach: 0.4, lean: -0.08, scaleY: 1.06 },
    kazuya: { armUp: 1, armReach: 0.2, legFwdX: 8, legBackX: -8, lean: -0.14, scaleY: 1.05 },
    bowser: { armUp: 0.4, legFwdLift: 12, legBackLift: 12, lean: -0.18, scaleY: 1.08 },
    ganondorf: { armUp: 1, armReach: 0.3, armBackUp: 0.5, lean: -0.2, scaleY: 1.07 },
    falcon: { armUp: 0.3, legFwdX: 8, legFwdLift: 22, legBackLift: 6, lean: -0.1, scaleY: 1.06 },
    samus: { armUp: 1, armReach: 0.2, crouch: 0.5, lean: -0.06, scaleY: 0.96 },
    yoshi: { armUp: 0.3, legFwdX: 6, legFwdLift: 22, legBackLift: 8, lean: -0.14, scaleY: 1.05 },
    marth: { armUp: 1, armReach: 0.3, armBackUp: 0.3, legFwdX: 4, lean: -0.14, scaleY: 1.07 },
  },
  // 下スマッシュ (トレース仕様通り)。
  dsmash: {
    mario: { armUp: -0.5, armReach: 0.5, legFwdX: 14, legFwdLift: 4, lean: 0.1, crouch: 0.7, scaleY: 0.94 },
    link: { armUp: -0.6, armReach: 1, lean: 0.12, crouch: 0.7, scaleY: 0.94 },
    pikachu: { armReach: 0.9, armBackReach: 0.9, lean: 0.1, crouch: 0.6, scaleY: 0.94, scaleX: 1.08 },
    kirby: { legFwdX: 14, legBackX: -14, lean: 0.05, crouch: 0.75, scaleY: 0.94, scaleX: 1.1 },
    donkeyKong: { armUp: -0.8, armReach: 0.9, armBackReach: 0.9, lean: 0.08, crouch: 0.8, scaleY: 0.94 },
    fox: { legFwdX: 16, legFwdLift: 2, legBackX: -16, lean: 0.02, crouch: 0.65, scaleY: 0.95 },
    krool: { armUp: -0.5, lean: 0.25, crouch: 0.85, scaleY: 0.88, scaleX: 1.12 },
    steve: { armUp: -0.6, armReach: 1, lean: 0.2, crouch: 0.8 },
    kazuya: { armUp: -0.7, armReach: 0.9, lean: 0.25, crouch: 0.8 },
    bowser: { armUp: -0.4, armReach: 1, legFwdX: 8, lean: 0.18, crouch: 0.4 },
    ganondorf: { armUp: -0.1, armReach: 1, lean: 0.2, crouch: 0.75 },
    falcon: { armUp: -0.3, armReach: 0.4, legFwdX: 16, legFwdLift: 10, lean: 0.1, crouch: 0.6, scaleY: 0.95 },
    samus: { armUp: -0.5, armReach: 0.8, legFwdX: 14, legFwdLift: 2, lean: 0.1, crouch: 0.7, scaleY: 0.94 },
    yoshi: { armUp: -0.4, armReach: 0.5, legFwdX: 12, legFwdLift: 2, lean: 0.1, crouch: 0.7, scaleY: 0.94 },
    marth: { armUp: -0.6, armReach: 1, lean: 0.12, crouch: 0.7, scaleY: 0.94 },
  },
  // 通常必殺 (DK のためパンチは表に入れない。専用ブランチを残す)。
  neutralB: {
    mario: { armReach: 1, armUp: 0.1, lean: 0.1 },
    link: { armReach: 0.9, armUp: 0.2, lean: 0.08 },
    pikachu: { armUp: 0.3, armReach: 0.8, lean: 0.06 },
    kirby: { armReach: 1, armUp: 0, lean: 0.12, crouch: 0.2 },
    fox: { armReach: 1, armUp: 0, lean: 0.08 },
    krool: { armReach: 1, armUp: 0.1, lean: 0.1 },
    steve: { armReach: 1, armUp: 0.3, lean: 0.1 },
    kazuya: { armReach: 1, armUp: 0.1, lean: 0.1 },
    bowser: { armReach: 0.8, armUp: 0.1, lean: 0.14, crouch: 0.2 },
    ganondorf: { armReach: 0.9, armUp: 0.1, lean: 0.12 },
  },
  // 横必殺: 前に突っ込む。
  sideB: {
    mario: { armReach: 0.8, armUp: 0.2, lean: 0.14, legFwdX: 8 },
    link: { armReach: 1, armUp: 0.1, lean: 0.1 },
    pikachu: { armReach: 0.8, lean: 0.16, legFwdX: 10 },
    kirby: { armReach: 1, armUp: 0.2, lean: 0.12 },
    donkeyKong: { armReach: 0.9, armUp: -0.2, lean: 0.16, crouch: 0.3 },
    fox: { armReach: 0.8, lean: 0.18, legFwdX: 10 },
    krool: { armReach: 1, armUp: 0.2, lean: 0.12 },
    steve: { armReach: 0.9, lean: 0.16, legFwdX: 8 },
    kazuya: { armReach: 1, armUp: 0.2, lean: 0.16, legFwdX: 8 },
    bowser: { armReach: 1, lean: 0.2, legFwdX: 8, crouch: 0.2 },
    ganondorf: { armReach: 1, lean: 0.2, legFwdX: 8 },
  },
  // 上必殺: 上昇の構え (トレース仕様通り)。
  upB: {
    mario: { armUp: 1, armReach: 0.2, legFwdLift: 8, legBackLift: 8, lean: -0.06, scaleY: 1.08 },
    link: { armUp: 0.2, armReach: 1, armBackReach: 1, legFwdLift: 6, legBackLift: 6, lean: 0, scaleY: 1.05 },
    pikachu: { armUp: -0.2, armReach: 0.6, armBackReach: 0.6, legFwdLift: 6, legBackLift: 6, lean: 0.18, scaleY: 0.95, scaleX: 1.06 },
    kirby: { armUp: 1, armReach: 0.2, legFwdLift: 4, lean: -0.06, scaleY: 1.08 },
    donkeyKong: { armUp: 0.2, armReach: 1, armBackReach: 1, legFwdLift: 6, legBackLift: 6, lean: 0.05 },
    fox: { armUp: 0.1, armReach: -0.4, armBackReach: -0.4, legFwdLift: 8, legBackLift: 8, lean: 0.2, scaleY: 1.08 },
    krool: { armUp: 0.6, armReach: 0.3, armBackUp: 0.6, legFwdLift: 6, legBackLift: 6, lean: -0.05, scaleY: 1.04 },
    steve: { armUp: -0.3, armReach: 0.5, armBackReach: 0.5, legFwdLift: 4, legBackLift: 4, lean: 0.14, scaleY: 0.94, scaleX: 1.06 },
    kazuya: { armUp: 0.8, armReach: 0.4, armBackReach: 0.4, armBackUp: 0.8, legFwdLift: 6, lean: -0.08, scaleY: 1.06 },
    bowser: { armUp: -0.3, legFwdLift: 6, lean: 0.1, crouch: 0.4, scaleY: 0.96, scaleX: 1.05 },
    ganondorf: { armUp: 1, armReach: 0.4, armBackUp: 0.5, legFwdLift: 6, lean: -0.08, scaleY: 1.07 },
    falcon: { armUp: 1, armReach: 0.3, armBackUp: 0.8, legFwdLift: 4, legBackLift: 4, lean: -0.04, scaleY: 1.1 },
    samus: { armUp: 0.4, armReach: 0.6, armBackReach: 0.6, legFwdLift: 6, legBackLift: 6, lean: 0, scaleY: 0.94, scaleX: 1.06 },
    yoshi: { armUp: 0.9, armReach: 0.8, lean: 0.14, scaleY: 1.05 },
    marth: { armUp: 1, armReach: 0.4, armBackUp: -0.3, legFwdLift: 4, legBackLift: 4, lean: -0.04, scaleY: 1.1 },
  },
  // 下必殺: 下に構える。
  downB: {
    mario: { crouch: 0.7, armReach: 0.6, armUp: -0.4, lean: 0.1 },
    link: { crouch: 0.6, armReach: 0.7, armUp: -0.3 },
    pikachu: { armUp: 1, armReach: 0.3, lean: -0.06, legFwdLift: 6 },
    kirby: { crouch: 0.8, armUp: -0.5, scaleY: 0.9, scaleX: 1.1 },
    donkeyKong: { crouch: 0.8, armReach: 0.8, armBackReach: 0.8, armUp: -0.6 },
    fox: { crouch: 0.5, armReach: 0.7, armUp: 0.2 },
    krool: { crouch: 0.5, armReach: 0.7, armUp: 0.2 },
    steve: { armUp: 1, armReach: 0.3, lean: -0.08 },
    kazuya: { crouch: 0.7, armReach: 0.8, lean: 0.1 },
    bowser: { crouch: 0.8, armUp: -0.5, scaleY: 0.9, scaleX: 1.1 },
    ganondorf: { crouch: 0.8, armUp: -0.5, scaleY: 0.9 },
  },
};
/** キャラ別 攻撃ポーズ表 (構えコマ)。windup 時に active ポーズの代わりに
    使う。仕様書のコマ1 (振りかぶり・ため) にあたる。表に無い (キャラ, 技) は
    active ポーズを 0.35 倍で代用する。 */

const ATTACK_POSES_WINDUP: Record<string, Record<string, PoseVals>> = {
  // 横スマッシュ (振り抜きの姿勢)。
  fsmash: {
    mario: { armUp: -0.2, armReach: -0.7, legBackX: -6, lean: -0.18, crouch: 0.25 },
    link: { armUp: 0.9, armReach: -0.6, armBackReach: 0.4, lean: -0.14, crouch: 0.2 },
    pikachu: { armUp: -0.3, armBackUp: -0.2, lean: -0.2, crouch: 0.25, scaleY: 0.97 },
    kirby: { armBackReach: -0.3, legBackX: -6, lean: -0.16, crouch: 0.3 },
    donkeyKong: { armUp: -0.2, armReach: -0.4, armBackReach: -0.4, lean: -0.08, crouch: 0.2 },
    fox: { armBackReach: -0.2, legFwdLift: 4, lean: 0.1, crouch: 0.5 },
    krool: { armUp: 0.6, armReach: -0.8, armBackUp: 0.5, legFwdX: -4, legBackX: -10, lean: -0.22, crouch: 0.3 },
    steve: { armUp: 0.1, armReach: -0.8, lean: -0.08, crouch: 0.1 },
    kazuya: { armUp: 0.5, armReach: -0.3, lean: -0.1, crouch: 0.5 },
    bowser: { armBackReach: -0.3, lean: 0.05, crouch: 0.4 },
    ganondorf: { armUp: 1, armReach: -0.5, armBackReach: 0.3, lean: -0.16, crouch: 0.2 },
    falcon: { armUp: -0.2, armReach: -0.9, legBackX: -8, lean: -0.26, crouch: 0.2 },
    samus: { armUp: -0.1, armReach: -0.8, legBackX: -6, lean: -0.16, crouch: 0.2 },
    yoshi: { armUp: -0.2, armReach: -0.3, legBackX: -6, lean: -0.22, crouch: 0.15 },
    marth: { armUp: 1, armReach: -0.6, armBackReach: 0.3, lean: -0.14, crouch: 0.2 },
  },
  // 上スマッシュ (トレース仕様通り)。
  usmash: {
    mario: { armUp: -0.4, armReach: -0.2, lean: 0.1, crouch: 0.5 },
    link: { armUp: 0.4, armReach: -0.5, lean: -0.08, crouch: 0.15 },
    pikachu: { armUp: -0.2, lean: 0.05, crouch: 0.5 },
    kirby: { legBackX: -4, lean: 0.05, crouch: 0.4 },
    donkeyKong: { armUp: -0.3, armBackUp: -0.3, lean: 0.05, crouch: 0.4 },
    fox: { legFwdLift: 4, lean: 0.08, crouch: 0.5 },
    krool: { armUp: -0.5, lean: 0.12, crouch: 0.6 },
    steve: { armUp: 0.8, armReach: 0.2, lean: -0.1, crouch: 0.1 },
    kazuya: { armUp: -0.3, armBackUp: -0.3, legFwdX: 6, legBackX: -8, lean: 0.1, crouch: 0.6 },
    bowser: { armUp: -0.4, lean: 0.1, crouch: 0.8, scaleY: 0.92, scaleX: 1.08 },
    ganondorf: { armUp: -0.6, armReach: 0.4, lean: 0.08, crouch: 0.4 },
    falcon: { armUp: -0.2, lean: 0.05, crouch: 0.5, legBackX: -6 },
    samus: { armUp: -0.5, armReach: 0.3, lean: 0.06, crouch: 0.5 },
    yoshi: { armUp: -0.2, lean: 0.05, crouch: 0.5, scaleY: 0.95, scaleX: 1.06 },
    marth: { armUp: -0.5, armReach: 0.4, lean: 0.05, crouch: 0.4 },
  },
  // 下スマッシュ (トレース仕様通り)。
  dsmash: {
    mario: { armUp: -0.3, lean: 0.08, crouch: 0.7 },
    link: { armUp: -0.3, armReach: 0.5, lean: 0.05, crouch: 0.7 },
    pikachu: { lean: 0.05, crouch: 0.5, scaleY: 0.96 },
    kirby: { legFwdX: 8, legBackX: -8, lean: 0.05, crouch: 0.7 },
    donkeyKong: { armReach: -0.4, armBackReach: -0.4, lean: 0.05, crouch: 0.6 },
    fox: { legFwdX: 6, legBackX: -6, crouch: 0.7 },
    krool: { armReach: -0.3, armBackReach: -0.3, lean: 0.1, crouch: 0.6 },
    steve: { armUp: -0.4, armReach: 0.5, lean: 0.2, crouch: 0.8 },
    kazuya: { armUp: 0.2, armReach: 1, armBackReach: 1, legFwdX: 8, legBackX: -8, crouch: 0.2 },
    bowser: { armUp: 0.1, armReach: 0.7, lean: 0.1, crouch: 0.3 },
    ganondorf: { armUp: -0.2, armReach: 0.5, lean: 0.1, crouch: 0.7 },
    falcon: { armUp: -0.2, lean: 0.05, crouch: 0.6 },
    samus: { armUp: -0.3, lean: 0.05, crouch: 0.7 },
    yoshi: { armUp: -0.3, lean: 0.05, crouch: 0.7 },
    marth: { armUp: -0.3, armReach: 0.3, lean: 0.05, crouch: 0.7 },
  },
  // 空前: 前に突き出す。
  fair: {
    mario: { armUp: 1, armReach: 0.2, lean: -0.05, scaleY: 1.04 },
    link: { armUp: 0.7, armReach: -0.4, lean: -0.08 },
    pikachu: { armUp: 0.2, lean: -0.08, scaleY: 0.97 },
    kirby: { legFwdX: 6, legFwdLift: 6, lean: 0.08 },
    donkeyKong: { armUp: 1, armBackUp: 0.8, lean: -0.06, scaleY: 1.03 },
    fox: { legFwdX: 6, legFwdLift: 6, lean: 0.06 },
    krool: { armBackReach: 0.4, legFwdX: 4, legFwdLift: 8, lean: 0.05 },
    steve: { armUp: 1, armReach: 0.1, lean: -0.05 },
    kazuya: { armUp: 0.2, armReach: 0.5, legFwdX: 6, lean: 0.05 },
    bowser: { armUp: 0.8, armReach: 0.3, lean: 0.05 },
    ganondorf: { armUp: 1, armReach: 0.2, lean: -0.1, scaleY: 1.04 },
    falcon: { armUp: -0.2, armReach: -0.3, legBackX: -8, legBackLift: 10, lean: -0.14 },
    samus: { armUp: 0.2, armReach: -0.5, lean: -0.05 },
    yoshi: { armUp: -0.1, armReach: -0.3, lean: -0.16, crouch: 0.1 },
    marth: { armUp: 0.9, armReach: -0.5, lean: -0.08 },
  },
  // 空後: 後ろに蹴る・振る。
  bair: {
    mario: { armBackReach: 0.3, legBackX: -8, legBackLift: 6, lean: -0.05 },
    link: { armReach: 0.3, legBackX: -6, lean: -0.05 },
    pikachu: { legBackX: -8, legBackLift: 6, lean: -0.05 },
    kirby: { legBackX: -8, legBackLift: 6, lean: -0.05 },
    donkeyKong: { legBackX: -8, legBackLift: 6, lean: -0.05 },
    fox: { legBackX: -6, lean: -0.05 },
    krool: { armBackReach: -0.6, armBackUp: 0.6, lean: 0.1 },
    steve: { armUp: 1, armReach: 0.1, lean: -0.05 },
    kazuya: { armUp: 1, armBackUp: 0.5, lean: -0.08 },
    bowser: { legBackX: -8, legBackLift: 6, lean: -0.05 },
    ganondorf: { armUp: 0.2, armReach: -0.6, lean: -0.1 },
    falcon: { armBackReach: -0.3, lean: -0.05 },
    samus: { armBackReach: 0.2, legBackX: -8, legBackLift: 6, lean: 0.05 },
    yoshi: { armBackReach: 0.2, legBackX: -6, lean: 0 },
    marth: { armBackReach: 0.3, legBackX: -6, lean: -0.05 },
  },
  // 空上: 上に届くポーズ (トレース仕様通り)。
  uair: {
    mario: { armUp: 0.6, armReach: 0.2, legFwdLift: 6, lean: -0.05 },
    link: { armUp: 0.7, armReach: -0.3, lean: -0.06 },
    pikachu: { armUp: 0.3, lean: 0.05 },
    kirby: { legFwdLift: 6, lean: 0.05, crouch: 0.2 },
    donkeyKong: { armUp: -0.2, lean: 0.05 },
    fox: { armUp: 0.3, legFwdLift: 6, lean: -0.1 },
    krool: { armUp: -0.3, lean: 0.05, crouch: 0.4 },
    steve: { armUp: 0.7, armReach: 0.3, lean: -0.12 },
    kazuya: { armReach: 0.2, legFwdX: 4, legFwdLift: 8, lean: 0.05 },
    bowser: { armUp: 0.3, legFwdLift: 4, lean: 0.05 },
    ganondorf: { legFwdLift: 6, legBackLift: 4, lean: -0.12 },
    falcon: { armUp: 0.1, legFwdLift: 4, lean: -0.05 },
    samus: { armUp: 0.1, legFwdLift: 4, lean: 0.05, crouch: 0.2 },
    yoshi: { armUp: 0.1, legFwdLift: 2, lean: -0.03 },
    marth: { armUp: -0.4, armReach: 0.3, lean: 0.05 },
  },
  // 空下: 下に踏み込む・突き刺す。
  dair: {
    mario: { armUp: 1, armReach: 0.2, lean: -0.05, scaleY: 1.05 },
    link: { armUp: 0.8, armReach: 0.2, lean: -0.05 },
    pikachu: { armUp: -0.3, lean: 0.1, scaleY: 0.97 },
    kirby: { legFwdLift: 2, lean: 0.05, scaleY: 0.98 },
    donkeyKong: { armUp: 0.4, armBackUp: 0.4, legFwdLift: 4, lean: 0.05 },
    fox: { legFwdLift: 4, legBackLift: 4, lean: 0.05, scaleY: 1.02 },
    krool: { armUp: -0.2, legFwdLift: 6, lean: 0.1, scaleY: 0.96 },
    steve: { armUp: -0.5, armReach: 0.4, lean: 0.2, crouch: 0.6 },
    kazuya: { armReach: -0.3, lean: 0.1, crouch: 0.4, scaleY: 0.95 },
    bowser: { lean: 0.05, crouch: 0.3, scaleY: 0.98 },
    ganondorf: { armUp: -0.2, legFwdLift: 8, legBackLift: 8, lean: 0.05 },
    falcon: { armUp: -0.2, legFwdLift: 6, legBackLift: 6, lean: 0.05, crouch: 0.3 },
    samus: { armUp: 0, legFwdLift: 2, lean: 0.05 },
    yoshi: { armUp: -0.1, legFwdLift: 4, lean: 0.05 },
    marth: { armUp: 0.8, armReach: -0.5, armBackReach: 0.3, lean: -0.1 },
  },
  // 空N: 体を丸めて回る。
  nair: {
    mario: { armBackReach: -0.2, legFwdX: 6, legFwdLift: 6, lean: 0.06 },
    link: { legFwdX: 6, legFwdLift: 6, lean: 0.05 },
    pikachu: { armUp: 0.2, lean: 0.05, scaleY: 0.97 },
    kirby: { armReach: 0.4, armBackReach: 0.4, scaleY: 0.96, scaleX: 1.05 },
    donkeyKong: { armUp: 0.2, armReach: 0.5, armBackReach: 0.5, lean: 0.05 },
    fox: { legFwdX: 6, legFwdLift: 6, lean: 0.05 },
    krool: { armUp: -0.3, lean: 0.15, crouch: 0.15 },
    steve: { armUp: 0.1, armReach: 0.7, lean: 0.05 },
    kazuya: { armReach: 0.5, lean: 0.08, crouch: 0.3 },
    bowser: { armReach: 0.6, armBackReach: 0.6, legFwdX: 6, legBackX: -6, lean: 0.05 },
    ganondorf: { legBackX: -8, legBackLift: 6, lean: 0.05 },
    falcon: { armReach: 0.2, legFwdX: 4, lean: 0.05 },
    samus: { armReach: 0.2, legFwdX: 4, lean: 0.05 },
    yoshi: { armReach: 0.2, legFwdX: 4, lean: 0.05 },
    marth: { armReach: 0.2, legFwdX: 4, lean: 0.05 },
  },
  // 弱 (トレース仕様通り)。
  jab: {
    mario: { armReach: 0.3, lean: 0.05 },
    link: { armUp: 0.5, armReach: -0.4, lean: -0.06 },
    pikachu: { armUp: -0.1, lean: -0.06 },
    kirby: { armReach: 0.3, lean: 0.05 },
    donkeyKong: { armUp: 0, armReach: 0.3, lean: 0.06 },
    fox: { armReach: 0.3, lean: 0.06 },
    krool: { armReach: 0.3, lean: 0.05 },
    steve: { armUp: 0.1, armReach: 0.4, lean: 0.05 },
    kazuya: { armUp: 0.2, armReach: 0.4, legFwdX: 4, legBackX: -6, lean: 0.05 },
    bowser: { armReach: 0.3, lean: 0.06 },
    ganondorf: { armReach: 0.3, lean: 0.05 },
    falcon: { armReach: 0.3, lean: 0.05 },
    samus: { armReach: 0.3, lean: 0.05 },
    yoshi: { armReach: 0.3, lean: 0.05 },
    marth: { armUp: 0.5, armReach: -0.4, lean: -0.06 },
  },
  // 上必殺: 上昇の構え (トレース仕様通り)。
  upB: {
    mario: { armUp: -0.3, armReach: -0.2, lean: 0.08, crouch: 0.6 },
    link: { armUp: 0.2, armReach: 0.6, lean: 0.05 },
    pikachu: { armUp: -0.2, lean: 0.1, scaleY: 0.94, scaleX: 1.06 },
    kirby: { armUp: 0.8, armReach: 0.3, lean: -0.05 },
    donkeyKong: { armUp: 0.1, armReach: 1, lean: 0.1 },
    fox: { armUp: 0.3, lean: 0.05, crouch: 0.6, scaleY: 0.96 },
    krool: { armUp: 0.3, lean: 0.05, crouch: 0.4 },
    steve: { armUp: 0.2, lean: 0.1, crouch: 0.4 },
    kazuya: { armUp: 0.4, armReach: 0.3, lean: 0.05, crouch: 0.5 },
    bowser: { lean: 0.05, crouch: 0.5, scaleY: 0.95, scaleX: 1.05 },
    ganondorf: { armUp: 0.8, armReach: 0.3, lean: -0.05, scaleY: 1.04 },
    falcon: { armUp: -0.2, lean: 0.08, crouch: 0.6 },
    samus: { armUp: 0.2, armReach: 0.3, armBackReach: 0.3, lean: 0, crouch: 0.4, scaleY: 0.95, scaleX: 1.05 },
    yoshi: { armUp: -0.2, armReach: -0.7, lean: -0.12, crouch: 0.1 },
    marth: { armUp: -0.4, armReach: 0.3, lean: 0.08, crouch: 0.6 },
  },
};
/** キャラ別 攻撃ポーズ表 (active 後半の 2 段目)。active の進行が半分を
    超えたら active ポーズの代わりに使う。前→後ろの薙ぎ払い (下スマッシュの
    後ろ斬り、リンク横スマッシュの 2 段目) や、クルール上スマッシュの腹落とし、
    ガノンドロフ空中Nの回し蹴りなど、仕様書でコマが分かれている 2 段技用。 */

const ATTACK_POSES_ACTIVE2: Record<string, Record<string, PoseVals>> = {
  // 横スマッシュ (振り抜きの姿勢)。
  fsmash: {
    link: { armUp: 0.4, armReach: 1, armBackReach: 0.3, lean: 0.16 },
  },
  // 上スマッシュ (トレース仕様通り)。
  usmash: {
    link: { armUp: 1, armReach: 0.5, lean: -0.1, scaleY: 1.06 },
    krool: { armUp: -0.6, armReach: 0.3, armBackReach: 0.3, lean: 0.3, crouch: 0.6, scaleY: 0.9, scaleX: 1.1 },
    falcon: { armUp: 0.2, legFwdX: 4, legFwdLift: 18, legBackLift: 14, lean: -0.06, scaleY: 1.05 },
  },
  // 下スマッシュ (トレース仕様通り)。
  dsmash: {
    mario: { armUp: -0.5, armBackReach: 0.5, legBackX: -14, legBackLift: 4, lean: -0.1, crouch: 0.7, scaleY: 0.94 },
    link: { armReach: -0.5, armBackReach: 1, armBackUp: -0.6, lean: -0.12, crouch: 0.7, scaleY: 0.94 },
    bowser: { armBackReach: -1, armBackUp: -0.4, legBackX: -8, lean: -0.18, crouch: 0.4 },
    ganondorf: { armReach: -0.6, armBackReach: -0.5, lean: -0.2, crouch: 0.75 },
    falcon: { armUp: -0.3, legBackX: -16, legBackLift: 10, lean: -0.08, crouch: 0.6, scaleY: 0.95 },
    samus: { armUp: -0.5, armBackReach: 0.8, legBackX: -14, legBackLift: 4, lean: -0.1, crouch: 0.7, scaleY: 0.94 },
    yoshi: { armUp: -0.4, armBackReach: 0.5, legBackX: -12, legBackLift: 2, lean: -0.08, crouch: 0.7, scaleY: 0.94 },
    marth: { armUp: -0.6, armBackReach: 1, armBackUp: -0.5, lean: -0.12, crouch: 0.7, scaleY: 0.94 },
  },
  // 空上: 上に届くポーズ (トレース仕様通り)。
  uair: {
    krool: { armUp: 0.8, armBackUp: 0.8, legFwdLift: 4, legBackLift: 4, lean: -0.2, scaleY: 0.98 },
  },
  // 空N: 体を丸めて回る。
  nair: {
    ganondorf: { armReach: 0.5, legFwdX: 16, legFwdLift: 10, lean: 0.14 },
    falcon: { armReach: 0.4, legFwdX: 14, legFwdLift: 12, lean: 0.12 },
    samus: { armReach: -0.2, legBackX: -14, legBackLift: 10, lean: -0.08 },
    marth: { armUp: -0.1, armBackReach: 1, lean: -0.1 },
  },
};

/** キャラ別 アピールポーズ (待機モーションと同じ癖を出す)。 */
const TAUNT_POSES: Record<string, PoseVals> = {
  mario: { armUp: 0.7, armReach: 0.3, lean: -0.05 },
  link: { armUp: 1, armReach: 0.3, lean: -0.03 },
  pikachu: { armUp: 0.5, armReach: 0.3, bobY: -4 },
  kirby: { scaleY: 1.06, bobY: -3 },
  donkeyKong: { armReach: 0.6, armBackReach: 0.6, lean: 0.1 },
  fox: { armUp: 0.4, armReach: 0.3, lean: 0.05 },
  krool: { armUp: 0.7, armReach: 0.3, lean: -0.05 },
  steve: { armUp: 0.8, armReach: 0.4, lean: -0.03 },
  kazuya: { armReach: 0.6, armBackReach: 0.6, lean: 0.08 },
  bowser: { scaleY: 1.04, bobY: -2, armReach: 0.3 },
  ganondorf: { armUp: 0.5, armReach: 0.3, lean: -0.08 },
};

// V-2409-NEW1: 崖上がり (通常上がり) の総F (fighterEngine.ts の LEDGE_DATA.normalTotal
// と同じ値。UFD「Ledge Stats」表。2026-11-18 調査)。エンジンの LEDGE_DATA は
// export されていないため、描画側で同じ表を持つ (値が変わったら両方を直すこと)。
// 未確認キャラ (R.O.B. ほか) はエンジンと同じく既定値 34F を使う。
const LEDGE_CLIMB_TOTAL_F: Record<string, number> = {
  mario: 34, link: 34, pikachu: 32, kirby: 33, donkeyKong: 34, fox: 34,
  krool: 34, steve: 34, kazuya: 34, bowser: 34, ganondorf: 33, samus: 32,
  falcon: 34, yoshi: 33, marth: 34, sephiroth: 34, rob: 34, chrom: 34,
  littlemac: 34, joker: 34,
};

// V-2409-NEW1: 通常の崖上がり中の進行度 (0 = 登り始め、1 = 上がりきり)。
// 登り中でなければ -1 を返す。エンジンは climbFromLedge で座標を地上へ移した
// 直後に ledgeClimbLockT = normalTotal/60 を入れる (fighterEngine.ts:11559-11564)。
// ジャンプ上がりも同じフィールドを使うが地上にいないため対象外 (grounded 必須)。
// 崖ロール・崖攻撃は ledgeClimbLockT を使わないため対象外 (ledgeRiseProgress で別途対応)。
function ledgeClimbProgress(f: MatchState["fighters"][number]): number {
  const lockT = f.ledgeClimbLockT ?? 0;
  if (lockT <= 0 || !f.grounded || f.ledge) return -1;
  const totalF = LEDGE_CLIMB_TOTAL_F[f.charId] ?? 34;
  const raw = 1 - lockT / (totalF / 60);
  const p = Math.min(1, Math.max(0, raw));
  return p * p * (3 - 2 * p); // スムーズステップ (登り始め・終わりをなめらかに)
}
// V-2417-NEW2: 崖ロール・崖攻撃の登り進行度 (0 = 登り始め、1 = 上がりきり)。
// 登り中でなければ null を返す。通常上がりの ledgeClimbProgress と排他
// (通常上がりは ledgeClimbLockT を使うが、ロール・攻撃は使わないため、
// こちらは getupAttackT / dodge を見る)。エンジンは climbFromLedge で
// 座標を地上へ移すため、登り動作は描画側でしか見せられない (通常上がりと同じ)。
// 判定はエンジンが既に出す値だけを使う (エンジン変更なし):
// ・崖攻撃: getupAttackTotalF が 55/56F (床起き上がり攻撃 45/46F・転倒攻撃
//   49/50F と区別できる) かつ getupAttackShieldBonus === 1 (崖攻撃だけの値)。
//   上がりは判定開始F (getupAttackStartF。マリオ 24F) までに終える
//   (縁に上がりきってから振り抜く)。
// ・崖ロール: dodge.kind === "roll" かつ dur が 45F (地上ロールは最大 39F、
//   受け身ロール 40F・起き上がり/転倒ロール 35F) かつ inv なし (他のロールは
//   inv 付き)。上がりは最初の 15F (総 45F の 1/3)。
// 戻り値の p はスムーズステップ済み (通常上がりと同じ)。
function ledgeRiseProgress(f: MatchState["fighters"][number]): { p: number; kind: "roll" | "attack" } | null {
  if (!f.grounded || f.ledge) return null;
  const gat = getupAttackTime(f);
  if (gat > 0) {
    const totalF = f.getupAttackTotalF ?? 0;
    if (totalF >= 55 && f.getupAttackShieldBonus === 1) {
      const riseF = f.getupAttackStartF && f.getupAttackStartF > 0 ? f.getupAttackStartF : totalF * 0.4;
      const elapsedF = totalF - gat * 60;
      const raw = Math.min(1, Math.max(0, elapsedF / riseF));
      if (raw >= 1 - 1e-9) return null; // 上がりきったら登り中でない (1e-9: 経過Fの浮動小数残差で境界を逃すのを防ぐ。エンジンと同じ流儀)。
      return { p: raw * raw * (3 - 2 * raw), kind: "attack" };
    }
    return null;
  }
  const d = f.dodge;
  if (d && d.kind === "roll" && !d.inv && d.dur * 60 >= 44.5) {
    const raw = Math.min(1, Math.max(0, (d.t * 60) / 15));
    if (raw >= 1 - 1e-9) return null; // 上がりきったら登り中でない (1e-9: 経過Fの浮動小数残差で境界を逃すのを防ぐ。エンジンと同じ流儀)。
    return { p: raw * raw * (3 - 2 * raw), kind: "roll" };
  }
  return null;
}

function computeFighterAnim(f: MatchState["fighters"][number], t: number): FighterAnim {
  const a: FighterAnim = { ...IDLE_ANIM };
  const dizzy = f.shieldBreak > 0;
  const speed = Math.abs(f.vx);
  const canAct = f.hitstun <= 0 && !dizzy && f.tauntT <= 0;
  // 歩行と走行の境目: キャラごとの歩行速度・走行速度 (410 × 倍率) で分ける。
  const ch = getCharacter(f.charId);
  const walkMax = 410 * ch.walkSpeed;
  const runMax = 410 * ch.runSpeed;
  const runFrac = Math.min(1, Math.max(0, (speed - walkMax) / Math.max(1, runMax - walkMax)));
  a.runFrac = runFrac;

  // --- 待機: 呼吸の上下 + 体重移動 + 腕の揺れ + 瞬き ---
  // 身長約 100px のキャラで見えるよう呼吸は ±5px まで大きくし、周期もゆっくりにする。
  // (歩行・空中・着地などの分岐が後で bobY を上書きするため、ここは待機時の既定値)。
  // §42: 待機はキャラ別の基本姿勢 (STATE_POSES.idle) に呼吸を重ねる
  // (bobY ±4 -> ±5、傾きは基本姿勢 + ±0.05)。
  const spIdle = interpStatePose(f.charId, "idle");
  a.bobY = Math.sin(t * 2.5) * 5;
  a.lean = (spIdle.lean ?? 0) + Math.sin(t * 2.5 + 0.6) * 0.05;
  a.armReach = (spIdle.armReach ?? 0.3) + Math.sin(t * 2.5 + 1.2) * 0.08;
  a.armBackReach = (spIdle.armBackReach ?? 0.1) + Math.sin(t * 2.5 + 1.2 + Math.PI) * 0.08;
  // 瞬き (約 3.7 秒ごとに 0.12 秒。P1/P2 でずらす)。
  a.blink = ((t + f.id * 1.3) % 3.7) < 0.12 ? 1 : 0;
  // キャラ固有の待機モーション (地上で静止しているとき、5 秒ごとに 0.8 秒)。
  // 本家は待機ポーズがランダムな間隔で出る (SmashWiki・Dragdown)。5 秒周期は近似。
  // 0.8 秒の窓で sin パルス (0→1→0) にして急な出入りをなくす。腕の動きは
  // トレース絵では見えない (絵に焼き込まれている) ため、全身の動き (bobY・
  // lean・scaleY) も付ける。これでフレーム絵でも待機モーションが見える。
  if (f.grounded && speed < 30 && canAct && !f.attack && !f.dodge && !f.shielding && !f.smashCharge && f.respawn <= 0) {
    const cycle = (t + f.id * 1.7) % 5;
    if (cycle >= 3.6 && cycle < 4.4) {
      const p = Math.sin(((cycle - 3.6) / 0.8) * Math.PI);
      if (f.charId === "mario") { a.armUp = 0.7 * p; a.armReach = 0.2 * p; a.lean += -0.06 * p; a.bobY -= 3 * p; a.scaleY += 0.03 * p; } // 帽子を直す
      else if (f.charId === "link") { a.armReach = 0.5 * p; a.armUp = 0.4 * p; a.lean += 0.1 * p; a.crouch = 0.15 * p; a.bobY -= 2 * p; a.scaleY += 0.02 * p; } // 剣盾を構え直す
      else if (f.charId === "pikachu") { a.armUp = 0.5 * p; a.bobY -= 6 * p; a.scaleY += 0.06 * p; } // ぴょんと跳ねる
      else if (f.charId === "kirby") { a.bobY -= 6 * p; a.scaleY += 0.08 * p; } // ぷにっと跳ねる
      else if (f.charId === "donkeyKong") { a.armReach = 0.6 * p; a.armBackReach = 0.6 * p; a.lean += 0.12 * p; a.bobY -= 2 * p; a.scaleY += 0.04 * p; } // 胸を叩く
      else if (f.charId === "krool") { a.armUp = 0.6 * p; a.armReach = 0.3 * p; a.lean += -0.08 * p; a.crouch = 0.1 * p; a.bobY -= 2 * p; a.scaleY += 0.02 * p; } // 王冠を直す
      else if (f.charId === "steve") { a.armUp = 0.5 * p; a.armReach = 0.4 * p; a.lean += 0.08 * p; a.bobY -= 1 * p; } // ツルハシを構え直してあたりを見回す (本家スティーブは待機モーションなしに近いので控えめ)
      else if (f.charId === "kazuya") { a.armReach = 0.6 * p; a.armBackReach = 0.6 * p; a.lean += 0.1 * p; a.bobY -= 2 * p; a.scaleY += 0.03 * p; } // 指の関節を鳴らす
      else if (f.charId === "bowser") { a.bobY -= 3 * p; a.scaleY += 0.05 * p; a.armReach = 0.3 * p; a.lean += 0.03 * p; } // 鼻を鳴らして甲羅を揺らす
      else if (f.charId === "ganondorf") { a.armReach = 0.4 * p; a.armUp = 0.3 * p; a.lean += -0.1 * p; a.bobY -= 2 * p; a.scaleY += 0.03 * p; } // マントを翻して髪をかき上げる
      else { a.armUp = 0.3 * p; a.lean += 0.08 * p; a.armReach = 0.3 * p; a.bobY -= 2 * p; } // フォックス: 耳をぴくりとさせて構える
    }
  }

  // --- 歩行 / 走行: 移動距離から位相を取る (止まれば足も止まる) ---
  // 歩行と走行で見た目を変える: 走行 (runFrac→1) は歩幅・足の上げ幅・前傾・腕振り
  // が大きくなる。位相の進み自体は速度に比例するので、走れば足の回転も速くなる。
  if (f.grounded && canAct && !f.attack && !f.dodge && !f.shielding && speed > 30) {
    a.walkAmp = Math.min(1, speed / 650);
    // V-FR6: 2D フレームと同期させる (1サイクル = ストライド px)。旧 0.045 rad/px
    // (140px/周) は本家の約7倍速で、左向きでは位相が逆行していた。
    // 2D と同じキー判定 (runFrac・runT) でストライドを合わせる。
    const wkey = runFrac > 0.5 ? (f.runT > 0.35 ? "run" : "dash") : "walk";
    // §42C: 抽出ハーネスでは jumpTrack / fighterStridePx が未定義のため typeof
    // ガード付きで参照し、未定義時は旧式 (f.x * 0.045) に落とす。抜き出される
    // 関数は自己完結でなければならない (DETAIL_STATS の罠と同じ) 。
    a.walkPhase = (typeof jumpTrack !== "undefined" && typeof fighterStridePx !== "undefined")
      ? (jumpTrack(f).dist / fighterStridePx(f.charId, wkey)) * Math.PI * 2
      : f.x * 0.045;
    const s1 = Math.sin(a.walkPhase);
    const s2 = Math.sin(a.walkPhase + Math.PI);
    // §42 状態別ポーズ: 歩行→走行で基本姿勢 (STATE_POSES.walk/run) を補間し、
    // 前傾・腕振り・上下動を強める (旧 §37 の 0.07 / 3 / 0.02 から)。
    const stride = 12 + 8 * runFrac;
    const lift = 10 + 7 * runFrac;
    a.legFwdX = s1 * stride * a.walkAmp;
    a.legFwdLift = Math.max(0, s2) * lift * a.walkAmp;
    a.legBackX = s2 * stride * a.walkAmp;
    a.legBackLift = Math.max(0, s1) * lift * a.walkAmp;
    const spWalk = interpStatePose(f.charId, "walk");
    const spRun = interpStatePose(f.charId, "run");
    const leanBase = (spWalk.lean ?? 0.12) + ((spRun.lean ?? 0.22) - (spWalk.lean ?? 0.12)) * runFrac;
    const armBase = (spWalk.armReach ?? 0.35) + ((spRun.armReach ?? 0.8) - (spWalk.armReach ?? 0.35)) * runFrac;
    a.lean = leanBase + 0.08 * a.walkAmp + 0.1 * runFrac; // 走るほど前傾
    a.bobY = Math.abs(s1) * 4.5 * a.walkAmp * (1 + 0.45 * runFrac);
    a.scaleY = 1 + Math.abs(s1) * 0.03 * a.walkAmp; // 歩行の上下動で縦に伸縮
    a.armReach = armBase * a.walkAmp;
    a.armBackReach = -armBase * a.walkAmp;
  }

  // --- ジャンプスクワット: しゃがんでから伸びる ---
  // §42: ジャンプスクワットを深くする (しゃがみ 0.5 -> 0.6、横潰れ 0.97 -> 0.95)。
  if (f.jumpSquat > 0) {
    a.crouch = 0.6;
    a.scaleY = 1.04;
    a.scaleX = 0.95;
  }

  // --- 空中: 上昇は足をたたんで伸びる / 落下は足を伸ばす ---
  if (!f.grounded && f.respawn <= 0) {
    if (f.vy < -100) {
      // 上昇 (STATE_POSES.jump: 脚をたたんで伸び、腕を上げる)
      const spJump = interpStatePose(f.charId, "jump");
      a.scaleY = spJump.scaleY ?? 1.12; a.scaleX = spJump.scaleX ?? 0.94;
      a.legFwdLift = spJump.legFwdLift ?? 12; a.legBackLift = spJump.legBackLift ?? 9;
      a.legFwdX = spJump.legFwdX ?? 3; a.legBackX = spJump.legBackX ?? -3;
      a.armUp = spJump.armUp ?? 0.9; // 上昇は腕を上げる
      a.lean = spJump.lean ?? 0.14;
      a.bobY = 0;
    } else if (f.vy > 100) {
      // 落下 (STATE_POSES.fall: 急降下はさらに伸びて前に倒れる)
      const spFall = interpStatePose(f.charId, "fall");
      a.scaleY = f.fastFall ? 1.12 : (spFall.scaleY ?? 1.06); a.scaleX = f.fastFall ? 0.94 : (spFall.scaleX ?? 0.98);
      a.legFwdLift = spFall.legFwdLift ?? -5; a.legBackLift = spFall.legBackLift ?? -5;
      a.legFwdX = spFall.legFwdX ?? 4; a.legBackX = spFall.legBackX ?? -2;
      a.lean = f.fastFall ? 0.2 : (spFall.lean ?? 0.12);
      a.armReach = Math.max(a.armReach, spFall.armReach ?? 0.7); // 落下は腕を広げる
      a.armBackReach = Math.max(a.armBackReach, spFall.armBackReach ?? 0.7);
      a.bobY = 0;
    }
    // 空中回避: 体を丸める
    if (f.dodge && f.dodge.kind === "air") {
      // §37: 空中回避はさらに丸まる (脚を深くたたむ)。
      a.scaleY = 0.92; a.scaleX = 1.05;
      a.legFwdLift = 10; a.legBackLift = 10;
    }
  }

  // --- 着地: 潰れる (着地隙が長いほど大きく潰れる) ---
  // 復帰直後の着地 (無敵が残っている) はさらに深く潰れて着地ポーズが読める。
  if (f.grounded && f.landingLag > 0) {
    const sq = Math.min(0.16, f.landingLag * 0.6) + (f.invuln > 0 ? 0.04 : 0);
    a.scaleY = 1 - sq;
    a.scaleX = 1 + sq * 0.7;
    a.legFwdLift = 0; a.legBackLift = 0;
    a.crouch = Math.max(a.crouch, f.invuln > 0 ? 0.5 : 0.4);
  }

  // --- しゃがみ: 下を押して地上にいるとき (エンジンにしゃがみ状態はないので入力から導く) ---
  if (f.grounded && f.prevDown && canAct && !f.attack && !f.dodge && !f.shielding && speed < 30) {
    // §42 状態別ポーズ (STATE_POSES.crouch: 深くしゃがんで前に倒れる)
    const spCrouch = interpStatePose(f.charId, "crouch");
    a.crouch = spCrouch.crouch ?? 1;
    a.lean = spCrouch.lean ?? 0.18;
    a.armReach = spCrouch.armReach ?? -0.3;
    a.armBackReach = spCrouch.armBackReach ?? -0.3;
    a.legFwdX = spCrouch.legFwdX ?? 8;
    a.legBackX = spCrouch.legBackX ?? -4;
  }

  // --- スマッシュのため中 (攻撃が始まる前): ためるほど深く構える ---
  // ため中のポーズは攻撃ブランチでは出せない (f.attack がまだ null のため)。
  if (f.smashCharge && !f.attack) {
    const chg = Math.min(1, f.smashCharge.t);
    a.charge = chg;
    if (f.smashCharge.kind === "fsmash") {
      a.armReach = -0.3 - chg * 0.4;
      a.lean = -0.16 - chg * 0.06;
      a.crouch = 0.3 + chg * 0.2;
    } else if (f.smashCharge.kind === "usmash") {
      a.crouch = 0.35 + chg * 0.35;
      a.armUp = 0.2 + chg * 0.5;
      a.lean = -0.05;
    } else {
      a.crouch = 0.5 + chg * 0.25;
      a.armReach = 0.2 + chg * 0.5;
      a.armBackReach = 0.2 + chg * 0.5;
    }
  }

  // --- 攻撃: ため→振り→後隙をフレーム進行から補間 ---
  if (f.attack) {
    const def = attackDefOf(f, f.attack.kind);
    const at = f.attack.t;
    const phase: "windup" | "active" | "recovery" =
      at < def.startup ? "windup" : at < def.startup + def.active ? "active" : "recovery";
    a.attackPhase = phase;
    // 離した瞬間のため量 (0..1)。ためスマッシュの振りの大きさに使う。
    a.charge = f.attack.charge ?? 0;
    const k = f.attack.kind;
    const reach = (w: number, ac: number, r: number) => (phase === "windup" ? w : phase === "active" ? ac : r);
    if (k === "fsmash") {
      // ため中は後ろに引く。振りで大きく前に。charge は離した瞬間のため量
      // (f.smashCharge は離した時点で null になるため attack.charge を見る)。
      const charge = a.charge;
      a.armReach = phase === "windup" ? -0.3 - charge * 0.4 : reach(-0.3, 1, 0.3);
      // §38 攻撃の見え方: ため・振りの傾きを強くする (旧 -0.16 / 0.18)。
      a.lean = phase === "windup" ? -0.24 - charge * 0.06 : reach(-0.24, 0.28, 0.05);
      a.crouch = phase === "windup" ? 0.3 : 0;
    } else if (k === "usmash") {
      a.crouch = phase === "windup" ? 0.4 + a.charge * 0.3 : 0.1;
      a.armUp = reach(0.2 + a.charge * 0.4, 1, 0.4);
      a.armReach = 0;
      a.lean = -0.05;
    } else if (k === "dsmash") {
      a.crouch = phase === "windup" ? 0.55 + a.charge * 0.25 : 0.7;
      a.armReach = reach(0.2, 0.9, 0.3);
      a.armBackReach = reach(0.2, 0.9, 0.3);
      a.lean = 0;
    } else if (k === "utilt") {
      a.armUp = reach(0.1, 0.9, 0.3);
      a.lean = -0.04;
    } else if (k === "dtilt") {
      a.crouch = 0.6;
      a.armReach = reach(0.1, 0.8, 0.3);
      a.armUp = -0.7;
    } else if (k === "ftilt" || k === "jab" || k === "dash") {
      a.armReach = reach(0.1, 1, 0.3);
      a.lean = reach(-0.08, k === "dash" ? 0.25 : 0.2, 0.02);
      if (k === "dash") a.legFwdX = 8;
    } else if (k === "nair" || k === "air") {
      // 空中攻撃は体を丸める
      a.legFwdLift = 7; a.legBackLift = 7;
      a.armReach = 0.5; a.armBackReach = 0.5;
      a.scaleY = 0.96; a.scaleX = 1.04;
    } else if (k === "fair") {
      a.legFwdX = reach(2, 16, 6); a.legFwdLift = reach(2, 6, 2);
      a.armReach = 0.4;
      a.lean = 0.1;
    } else if (k === "bair") {
      a.legBackX = reach(-2, -16, -6); a.legBackLift = reach(2, 6, 2);
      a.armBackReach = 0.4;
      a.lean = -0.08;
    } else if (k === "uair") {
      a.legFwdLift = reach(2, 11, 4);
      a.armUp = reach(0.1, 0.9, 0.3);
      a.scaleY = 1.04; a.scaleX = 0.97;
    } else if (k === "dair") {
      a.legFwdLift = -4; a.legBackLift = -4;
      a.armUp = -0.6;
      a.lean = 0.18;
      a.scaleY = 1.05; a.scaleX = 0.96;
      // スティーブの金床失敗モーション (C-A6): 鉄なしは金床が出ず、肩をすくめる。
      if (f.charId === "steve" && f.attack.fail) {
        a.armUp = 0.5; a.armReach = 0.4; a.lean = -0.12;
        a.scaleY = 0.98; a.scaleX = 1.02;
      }
    } else if (k === "upB") {
      a.armUp = 1;
      a.scaleY = 1.05; a.scaleX = 0.96;
      a.legFwdLift = 6; a.legBackLift = 6;
    } else if (k === "downB") {
      a.crouch = 0.7;
      a.armReach = 0.5;
      a.armUp = -0.5;
    } else if (k === "sideB") {
      a.armReach = 0.7;
      a.lean = 0.24;
      a.legFwdX = 6;
    } else if (k === "neutralB" && f.attack.behavior === "chargePunch") {
      // DK ジャイアントパンチの振り: ため量が大きいほど大きく踏み込む
      const chg = a.charge;
      a.armReach = reach(-0.5 - chg * 0.2, 1.1, 0.3);
      a.lean = reach(-0.18, 0.26 + chg * 0.08, 0.04);
      a.crouch = phase === "windup" ? 0.35 : 0.1;
      if (phase === "active") a.scaleY = 1.04;
    } else {
      // neutralB / special / grab 系: 前に手を出す
      a.armReach = reach(0.1, 0.85, 0.3);
      a.lean = 0.1;
    }
    // 振りの瞬間は少しだけ体を伸ばす
    if (phase === "active") a.scaleY = Math.max(a.scaleY, 1.02);
  }

  // --- キャラ別 攻撃ポーズ (上書き): 技ごとに腕・脚・体の向きをキャラらしく変える ---
  // ポーズはトレース仕様 (SMASH_POSES_2026-11-15.md) のコマ分けに合わせて
  // 構え (windup) / 振り抜き (active) / 後隙 (recovery) で切り替える。
  // 構えの表が無い技は active ポーズを 0.35 倍で代用する。
  // 2 段の技は active の後半で ACTIVE2 ポーズに切り替わる。
  if (f.attack) {
    const k = f.attack.kind;
    const ph = a.attackPhase ?? "windup";
    // 1Fキーフレーム補間 (§34): 技の進行フレーム (60fps) で前後のキーフレームを
    // 線形補間する。データがある技はキーフレームを優先し、無い技 (NB・下Bの FLUDD
    // など) は従来の3表 (WINDUP / ATTACK_POSES / ACTIVE2) のまま。
    // 地上/空中版がある必殺ワザは攻撃開始時の grounded で切り替える。
    const kfPose = interpAttackPose(f.charId, k, f.attack.t * 60, f.attack.grounded === false);
    if (kfPose) {
      applyAnimPose(a, kfPose, 1);
    } else if (ph === "windup") {
      const wp = ATTACK_POSES_WINDUP[k]?.[f.charId];
      if (wp) applyAnimPose(a, wp, 1);
      else {
        const pose = ATTACK_POSES[k]?.[f.charId];
        if (pose) applyAnimPose(a, pose, 0.35);
      }
    } else if (ph === "active") {
      const def = attackDefOf(f, f.attack.kind);
      const activeFrac = Math.min(1, Math.max(0, (f.attack.t - def.startup) / Math.max(0.001, def.active)));
      const pose2 = activeFrac > 0.5 ? ATTACK_POSES_ACTIVE2[k]?.[f.charId] : undefined;
      const pose = pose2 ?? ATTACK_POSES[k]?.[f.charId];
      if (pose) applyAnimPose(a, pose, 1);
    } else {
      const pose = ATTACK_POSES[k]?.[f.charId];
      if (pose) applyAnimPose(a, pose, 0.5);
    }
  }

  // --- 起き上がり攻撃: 低く構えて足を払うように振り抜く (倒れた状態からの反撃) ---
  // engine が出す getupAttackT / getupT / getupAttack、または attack.kind
  // "getupAttack" を読む。汎用の攻撃ポーズを上書きして低いスイープにする。
  if (getupAttackTime(f) > 0) {
    a.crouch = 0.75;
    a.scaleY = 0.96; a.scaleX = 1.04;
    a.armReach = 1;
    a.armUp = -0.7; // 低く払う
    a.armBackReach = -0.3;
    a.lean = 0.14;
    a.legFwdX = 14; a.legFwdLift = 2;
    a.legBackX = -8; a.legBackLift = 4;
    a.bobY = 0;
    // 1Fキーフレーム補間 (§34): 起き上がり攻撃 (全体 36F) は getupFront の
    // キーフレームで上書きする。データがあるのは fox・kirby・link・pikachu のみ。
    const kfGetup = interpAttackPose(f.charId, "getupAttack", (0.6 - getupAttackTime(f)) * 60);
    if (kfGetup) applyAnimPose(a, kfGetup, 1);
  }

  // --- 被弾: のけぞる。ヒットストップ中 (flashing) は体を反らせて震える ---
  if (f.flashing > 0 || f.hitstun > 0) {
    // §42 状態別ポーズ (STATE_POSES.hurt / launch: のけぞり・発射ポーズ)
    const spHurt = interpStatePose(f.charId, "hurt");
    a.lean = spHurt.lean ?? -0.3;
    a.armUp = spHurt.armUp ?? 0.7;
    a.armReach = spHurt.armReach ?? 0.4;
    a.armBackReach = spHurt.armBackReach ?? 0.3;
    if (f.flashing > 0) a.bobY += Math.sin(t * 60) * 1.2;
    if (f.hitstun > 0 && !f.grounded) {
      a.legFwdLift = spHurt.legFwdLift ?? 6; a.legBackLift = spHurt.legBackLift ?? 6; // 吹っ飛び中は足をたたむ
      a.scaleY = spHurt.scaleY ?? 1.03;
    }
    if (f.hitstun > 0 && !f.grounded && Math.hypot(f.vx, f.vy) > 500) {
      // 強く吹っ飛ばされた瞬間: 体を大きく反らせて両腕を広げる (本家の発射ポーズ)。
      const spLaunch = interpStatePose(f.charId, "launch");
      a.lean = spLaunch.lean ?? -0.34;
      a.armUp = spLaunch.armUp ?? 1;
      a.armReach = spLaunch.armReach ?? 0.6;
      a.armBackReach = spLaunch.armBackReach ?? 0.6;
      a.legFwdLift = spLaunch.legFwdLift ?? 10; a.legBackLift = spLaunch.legBackLift ?? 10;
      a.scaleY = spLaunch.scaleY ?? 1.06;
    }
  }

  // --- 吹っ飛び (タンブル): 空中でヒットストゥン中かつ速度が大きいとき回転してもがく ---
  // 本家は発射速度が一定以上でタンブルに移行する。弱い攻撃 (速度 380px/s 以下) は
  // 今まで通りのけぞるだけ。回転は sin で往復させ、ヒットストゥンが切れると収まる。
  if (!f.grounded && f.hitstun > 0 && f.respawn <= 0) {
    const spd = Math.hypot(f.vx, f.vy);
    const tumbleAmt = Math.min(1, Math.max(0, (spd - 380) / 220));
    if (tumbleAmt > 0) {
      a.tumble = Math.sin(t * 11) * 0.55 * tumbleAmt;
      if (f.reeling) {
        // S-NEW18 のけぞり (本家 Reeling / DamageFlyRoll): 螺旋を描きながら
        // 吹っ飛ぶ本家のポーズは、体を反らせて両腕を広げた発射ポーズ
        // (上の発射ポーズと同じ値)。もがき (手足をばたつかせる) ではなく
        // 手足を伸ばしたまま回る。フレーム絵のパスでは回転 (anim.tumble)
        // だけが描画に効き、このポーズはベクター描画のキャラに効く。
        a.lean = -0.34;
        a.armUp = 1; a.armReach = 0.6; a.armBackReach = 0.6;
        a.legFwdLift = 10; a.legBackLift = 10;
        a.legFwdX = 0; a.legBackX = 0;
        a.scaleY = 1.06;
      } else {
        const flail = Math.sin(t * 22);
        a.legFwdLift = 6 + Math.max(0, flail) * 5;
        a.legBackLift = 6 + Math.max(0, -flail) * 5;
        a.legFwdX = 4; a.legBackX = -4;
        a.armUp = 1;
        a.armReach = -0.3;
        a.armBackReach = -0.3;
        a.scaleY = 1.02;
      }
    }
  }

  // --- メテオで叩き落とされた: タンブルを下向きに読ませる ---
  // engine の f.meteorSlam は空中でメテオを受けた間だけ true (受け身不可)。
  // 既存のタンブル回転はそのままに、足を上に跳ね上げ・腕を上に・少し前傾して
  // 頭から落ちていく姿勢にする。
  if (f.meteorSlam && !f.grounded && f.hitstun > 0) {
    a.legFwdLift = 10; a.legBackLift = 10; // 足を上に跳ね上げる
    a.armUp = 1; // 腕を上に (頭を下にした姿勢)
    a.armReach = -0.3;
    a.armBackReach = -0.3;
    a.lean = 0.12;
    a.scaleY = 1.04; a.scaleX = 0.96;
  }

  // --- シールド: ガード姿勢 (少ししゃがんで両腕を前に) ---
  if (f.shielding) {
    // §42 状態別ポーズ (STATE_POSES.shield: 深く構えて両腕を前に)。
    const spShield = interpStatePose(f.charId, "shield");
    a.crouch = Math.max(a.crouch, spShield.crouch ?? 0.55);
    a.armReach = spShield.armReach ?? 0.85;
    a.armBackReach = spShield.armBackReach ?? 0.85;
    a.armUp = spShield.armUp ?? 0.35;
    a.lean = spShield.lean ?? 0.05;
    if (f.shield < 25) a.bobY += Math.sin(t * 30) * 0.8; // 残量が少ないとガードが震える
  }

  // --- 回避・受け身ロール: その場はしゃがむ / 前転・後転は方向別に丸まる ---
  // 受け身の前転・後転 (techKind "rollFwd"/"rollBack"。旧 "roll" や通常ロールは
  // f.dodge.back で判別) も同じロールで描く。前に転がるほど前傾して丸まり、
  // 後ろに転がるほど後傾して足を後ろに跳ね上げる。lean は向いている方向が
  // 基準 (+ が前)。techKind は KO まで残るため、受け身直後 (techFlash > 0)
  // のときだけ techKind を信じる。
  if (f.dodge && f.dodge.kind !== "air") {
    if (f.dodge.kind === "roll") {
      const tk = techKindOf(f);
      const fwd = f.techFlash > 0 && tk === "rollFwd" ? true
        : f.techFlash > 0 && tk === "rollBack" ? false
        : !f.dodge.back;
      a.crouch = 0.7;
      a.scaleY = 0.9; a.scaleX = 1.08; // 転がるときは丸まる
      // §38 T-5: 前転・後転の傾きを大きくして読みやすくする (旧 ±0.24/0.20)。
      a.lean = fwd ? 0.35 : -0.35;
      a.legFwdLift = fwd ? 9 : 4;
      a.legBackLift = fwd ? 4 : 9;
      a.legFwdX = fwd ? 6 : -6;
      a.legBackX = fwd ? -6 : 6;
      a.armReach = fwd ? 0.5 : -0.3;
      a.armBackReach = fwd ? -0.2 : 0.5;
      a.bobY = 0;
      // V-2706-NEW37: ロールのキャラ固有モーション (SmashWiki「Roll」L18-21)。
      // xcordのロスター20キャラのうち固有の見た目があるのは3種のみ:
      // カービィ=側転 (体ごと1回転。rollRot で描画を回す)、ヨッシー=タマゴ
      // (extra.egg でタマゴの殻を被せる。drawFighter 側で設定)、サムス=
      // モーフボール (extra.morphBall。ボールは丸いまま地面に置くため潰しを
      // 掛けない。drawFighter 側で設定)。ゼルダ／ミュウツーのステップバック・
      // スライド、パルテナ／ロゼッタのテレポートはロスター外のため対象なし。
      // 既定 (他17キャラ) は前転・後転の丸まりのまま。サムスのみ遅い
      // (前34F・後39F)。ヨッシーは Ultimate では標準 (前30F・後35F)。
      // (SmashWiki Roll 表。スマブラ4時代は遅かったが Ultimate で高速化。)
      if (f.charId === "kirby") {
        const rollP = f.dodge ? Math.min(1, f.dodge.t / Math.max(0.001, f.dodge.dur)) : 0;
        a.rollRot = (fwd ? 1 : -1) * rollP * Math.PI * 2;
      } else if (f.charId === "samus") {
        // モーフボールは丸いまま転がる (潰し・傾きなし)。
        a.crouch = 0; a.scaleY = 1; a.scaleX = 1; a.lean = 0;
      }
    } else {
      a.crouch = 0.65;
      a.scaleY = 0.94; a.scaleX = 1.05;
    }
  }

  // --- その場受け身: 受け身が決まった瞬間 (techFlash) はしゃがんで構える ---
  // techKind "inplace" (方向を押さない受け身) はロールにならないため、ここで
  // しゃがみ + 前腕のポーズを付ける。壁・天井受け身も同じく固まる。
  // 新しいヒットストゥンが始まっていたら被弾ポーズを優先するため hitstun <= 0 を付ける。
  if (f.techFlash > 0 && !f.dodge && f.hitstun <= 0) {
    a.crouch = Math.max(a.crouch, 0.55);
    a.scaleY = 0.95; a.scaleX = 1.04;
    a.armReach = 0.5; a.armBackReach = 0.5; a.armUp = 0.2;
    a.lean = -0.05;
    a.bobY = 0;
  }

  // --- がけつかまり: ぶら下がり (両腕を上げ、足をたたむ) ---
  if (f.ledge) {
    // §42 状態別ポーズ (STATE_POSES.ledge: ぶら下がり。体を反らせて足をたたむ)
    const spLedge = interpStatePose(f.charId, "ledge");
    a.armUp = spLedge.armUp ?? 1;
    a.armReach = spLedge.armReach ?? 0.25;
    a.armBackReach = spLedge.armBackReach ?? 0.25;
    a.legFwdLift = spLedge.legFwdLift ?? 8; a.legBackLift = spLedge.legBackLift ?? 8;
    a.lean = spLedge.lean ?? -0.18;
    a.scaleY = spLedge.scaleY ?? 0.96;
    a.bobY = Math.sin(t * 3) * 1.2; // ぶら下がってゆらゆら
  }

  // --- V-2409-NEW1: 崖上がり (通常上がり): ぶら下がりから立ち姿勢へ補間 ---
  // エンジンは登りの瞬間に座標を地上へ移すため、登り動作はここでしか見せられない。
  // climbP = 0 でぶら下がり姿勢、1 で通常の立ち姿勢 (現在の a の値) に一致し、
  // 終了時に段差なく立ち姿勢へ戻る。y 位置の持ち上げは drawFighter 側で行う。
  // §42C: 抽出ハーネスでは ledgeClimbProgress が未定義のため typeof ガード付き
  // で参照し、未定義時は -1（登り中でない）に落とす。抜き出される関数は
  // 自己完結でなければならない（jumpTrack と同じ罠）。
  const climbP = typeof ledgeClimbProgress !== "undefined" ? ledgeClimbProgress(f) : -1;
  if (climbP >= 0) {
    const spClimb = interpStatePose(f.charId, "ledge");
    const mix = (from: number, to: number) => from + (to - from) * climbP;
    a.armUp = mix(spClimb.armUp ?? 1, a.armUp);
    a.armReach = mix(spClimb.armReach ?? 0.25, a.armReach);
    a.armBackReach = mix(spClimb.armBackReach ?? 0.25, a.armBackReach);
    a.legFwdLift = mix(spClimb.legFwdLift ?? 8, a.legFwdLift);
    a.legBackLift = mix(spClimb.legBackLift ?? 8, a.legBackLift);
    a.lean = mix(spClimb.lean ?? -0.18, a.lean);
    a.scaleY = mix(spClimb.scaleY ?? 0.96, a.scaleY);
    a.crouch = mix(0.45, a.crouch); // 崖の縁に体を引き寄せるため前かがみにしゃがむ
    a.bobY = mix(0, a.bobY); // 登り中は待機の呼吸の上下揺れを止める
  }
  // --- V-2417-NEW2: 崖ロール・崖攻撃の登り: ぶら下がりから各行動の姿勢へ補間 ---
  // 通常上がりの climbP ブロックと同じ流儀。riseP = 0 でぶら下がり姿勢、1 で
  // 現在の a (ロールなら丸まった前転姿勢、攻撃なら低いスイープ姿勢) に一致する。
  // climbP と排他 (通常上がり中は riseP が null になる)。y 位置の持ち上げは
  // drawFighter 側で行う。
  // §42C: 抽出ハーネスでは ledgeRiseProgress が未定義のため typeof ガード付き
  // で参照し、未定義時は登り中でない (null) に落とす。抜き出される関数は
  // 自己完結でなければならない (jumpTrack と同じ罠)。
  const riseP = climbP < 0 && typeof ledgeRiseProgress !== "undefined" ? ledgeRiseProgress(f) : null;
  if (riseP != null) {
    const spRise = interpStatePose(f.charId, "ledge");
    const rp = riseP.p;
    const mixRise = (from: number, to: number) => from + (to - from) * rp;
    a.armUp = mixRise(spRise.armUp ?? 1, a.armUp);
    a.armReach = mixRise(spRise.armReach ?? 0.25, a.armReach);
    a.armBackReach = mixRise(spRise.armBackReach ?? 0.25, a.armBackReach);
    a.legFwdLift = mixRise(spRise.legFwdLift ?? 8, a.legFwdLift);
    a.legBackLift = mixRise(spRise.legBackLift ?? 8, a.legBackLift);
    a.lean = mixRise(spRise.lean ?? -0.18, a.lean);
    a.scaleY = mixRise(spRise.scaleY ?? 0.96, a.scaleY);
    a.crouch = mixRise(0.45, a.crouch); // 崖の縁に体を引き寄せるため前かがみにしゃがむ
    a.bobY = mixRise(0, a.bobY); // 登り中は待機の呼吸の上下揺れを止める
  }

  // --- アピール: 片手を上げる ---
  if (f.tauntT > 0) {
    a.armUp = 1;
    a.armReach = 0.3;
    a.lean = -0.05;
    a.bobY = -3;
  }
  // --- アピール (キャラ別): 待機モーションと同じ癖を出す ---
  if (f.tauntT > 0) {
    const tp = TAUNT_POSES[f.charId];
    if (tp) applyAnimPose(a, tp, 1);
  }

  // --- シールドブレイク (気絶): ふらふら + 頭上に星 ---
  if (dizzy) {
    // §42 状態別ポーズ (STATE_POSES.dizzy: ふらふら。よろめきを大きくする)
    const spDizzy = interpStatePose(f.charId, "dizzy");
    a.lean = (spDizzy.lean ?? -0.1) + Math.sin(t * 8) * 0.16;
    a.bobY = Math.sin(t * 8) * 1.5;
    a.armUp = spDizzy.armUp ?? 0.5;
    a.armReach = spDizzy.armReach ?? 0.3;
    a.stars = 0.75 + 0.25 * Math.sin(t * 6);
  }

  // --- ダウン (倒れている): 地面に横たわる (本家のダウン姿勢)。起き上がるまで立つことはない ---
  // §38 T-7: 潰れた画像のままにしない。前に大きく傾けて横たわる姿勢にし、
  // 起き上がり (直立) と区別が付くようにする。ジャブ・ロック中も同じ姿勢。
  if (f.downed > 0) {
    a.crouch = 1;
    a.scaleY = 0.45; a.scaleX = 1.4;
    a.lean = 0.5;
    a.armReach = 0.3; a.armBackReach = 0.3; a.armUp = -0.2;
    a.legFwdLift = 0; a.legBackLift = 0;
    a.bobY = 0;
  }

  // --- クランプル (魔神拳の Fist-Down 効果): 地面に崩れ落ちる (ダウンと同じ潰れた姿勢)。
  // 終了後は受け身ミス (ダウン) になる。体を包む電撃は drawFighter 側で描く。
  if (f.crumple > 0) {
    a.crouch = 1;
    a.scaleY = 0.45; a.scaleX = 1.4;
    a.lean = 0.5;
    a.armReach = 0.3; a.armBackReach = 0.3; a.armUp = -0.2;
    a.legFwdLift = 0; a.legBackLift = 0;
    a.bobY = 0;
  }

  // --- つかまれている: もがく / つかんでいる: 腕を前に ---
  if (f.grabbedBy != null) {
    a.legFwdLift = 6; a.legBackLift = 6;
    a.bobY += Math.sin(t * 25) * 1.5;
    a.armUp = 0.6;
  } else if (f.grabbing != null) {
    a.armReach = 0.8;
    a.lean = 0.1;
    // DK のつかみ運び: 背負っている間は両腕を後ろに回して支える
    if (isCargoCarrying(f)) {
      a.armReach = 0.3;
      a.armUp = 0.7;
      a.armBackReach = 0.5;
      a.lean = -0.06;
    }
  }

  // --- つかみ空振り: 手を伸ばして空を切り、大きく前にのけぞる (後隙 30F の見た目) ---
  if (f.grabWhiff > 0) {
    a.armReach = 1;
    a.armUp = -0.3;
    a.lean = 0.16;
    a.crouch = Math.max(a.crouch, 0.3);
    a.legFwdX = 6;
  }

  // --- コマンド投げの運び: 相手を頭上に持ち上げる (両腕を上げて支える) ---
  if (commandGrabOf(f)) {
    a.armUp = 1;
    a.armReach = 0.5;
    a.armBackReach = 0.5;
    a.armBackUp = 0.8;
    a.lean = -0.08;
    a.crouch = Math.max(a.crouch, 0.25);
  }

  // --- DK ジャイアントパンチため: 腕を後ろに引く (ためるほど深く構える) ---
  // 本家は腕をぐるぐる回してためる (フルまで約10回転・1回転≒11F)。
  // 回転を腕の前後・上下のサイン波で表す (ため量→回転角で同期)。
  if (f.punchCharging) {
    const pc = f.punchCharge;
    const sw = pc * Math.PI * 2 * 10;
    a.armReach = -0.3 - pc * 0.5 + Math.sin(sw) * 0.35;
    a.armUp = 0.6 + Math.cos(sw) * 0.35;
    a.armBackReach = -0.2 - pc * 0.3;
    a.lean = -0.1 - pc * 0.06;
    a.crouch = 0.25 + pc * 0.25;
    if (pc >= 1) a.bobY += Math.sin(t * 40) * 1.5; // 最大ためは体が震える
  }

  // --- 埋まっている (DK ヘッドバット): 地面から頭と腕だけ出してもがく ---
  // 体の大部分は drawFighter 側で地面のラインで切り取る。ここでは腕ともがきだけ決める。
  if (f.buried > 0) {
    a.armUp = 0.9;
    a.armReach = 0.4;
    a.armBackReach = 0.4;
    a.crouch = 0.6;
    a.lean = Math.sin(t * 25) * 0.06;
    a.bobY = Math.sin(t * 25) * 1.5;
    a.legFwdLift = 0; a.legBackLift = 0;
  }
  return a;
}


// A/D/W/S/F + 矢印キー。攻撃は F / / / L。
// 上・必殺・つかみ・アピールは FighterGame の P1 キーと同じ (E/G/R/T)。
// 1人用キーボード配置 (ローカルと同じ)。左手 WASD で移動、Space でジャンプ、
// 右手 J/K/L/U/I でアクション。「上」は W。W を押しながら J/K で
// 上強・上スマッシュ・上必殺。下 (S) とシールド (L) は別キー
// (同じキーだと空中でシールドが優先され、空下が出なくなる)。
const KEY_LEFT = ["KeyA"];
const KEY_RIGHT = ["KeyD"];
const KEY_DOWN = ["KeyS"];
const KEY_UP = ["KeyW"];
const KEY_JUMP = ["Space"];
const KEY_ATTACK = ["KeyJ"];
const KEY_SPECIAL = ["KeyK"];
const KEY_SHIELD = ["KeyL"];
const KEY_GRAB = ["KeyU"];
const KEY_TAUNT = ["KeyI"];
const GAME_KEYS = [...KEY_LEFT, ...KEY_RIGHT, ...KEY_DOWN, ...KEY_JUMP, ...KEY_SHIELD, ...KEY_ATTACK, ...KEY_UP, ...KEY_SPECIAL, ...KEY_GRAB, ...KEY_TAUNT];

type SearchedUser = { id: string; username: string; displayName: string | null; avatarUrl: string | null };

// ===== Stage visuals — shared block (BYTE-IDENTICAL in FighterGame.tsx and FighterOnline.tsx) =====
// drawStage + drawStageBackdrop + loupe / fast-fall stars / sudden-death vignette / landing dust.
// Original canvas art only. No Nintendo/Smash artwork, sprites, or background images.

function bgHash(i: number, salt: number): number {
  const v = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return v - Math.floor(v);
}

// 画面シェイクのオフセット (CAMERA §33 / 桜井式 C12)。
// 大・中・小・継続でパターン自体を変える (単なる振幅スケーリングではない)。
// 振幅は近似値 (V-0906-3: 本家の実測未確認。旧仮置き 大 8 / 中 5 / 小 3 / 継続 6
// から本家らしい強さへ寄せた: 大 10px / 中 6px / 小 4px / 継続 8px)。
// 画面固定の px 単位で返すため、カメラのズーム量によらず見た目の揺れ幅は一定
// (本家「寄り引きで振幅を変える」の同等物)。
// 最初に強く徐々に減衰するのは shake (0..1) の減衰で表現する。
function shakeOffset(shake: number, kind: "large" | "medium" | "small" | "quake" | null, t: number): { x: number; y: number } {
  if (shake <= 0.01) return { x: 0, y: 0 };
  const k = kind ?? "medium";
  const amp = k === "large" ? 10 : k === "small" ? 4 : k === "quake" ? 8 : 6;
  const a = amp * shake;
  if (k === "small") return { x: 0, y: a * Math.sin(t * 175) }; // 縦揺れのみ
  if (k === "quake") return { x: a * 0.6 * Math.sin(t * 57), y: a * 0.4 * Math.sin(t * 82 + 1) }; // 地震のような低周波の継続振動
  if (k === "large") return { x: a * Math.sin(t * 195), y: a * 0.8 * Math.sin(t * 170 + 0.7) };
  return { x: a * 0.5 * Math.sin(t * 145 + 1.3), y: a * Math.sin(t * 175) }; // 中: 縦 + 弱い横
}

// ステージ描画 (CAMERA §33 / C8・C12): シェイクはここでは掛けない。描画側の render で
// カメラ全体 (ステージ + ファイター) に桜井式シェイクを掛ける (カメラを動かす方式)。
// 視差には合成後のカメラ中心 (cx/cy) を渡す (従来は合成前の cam.x/cam.y でずれていた)。
// ---- ステージ背景キャッシュ (PERF: 低FPS・カクつきの主因対策) ----
// 空グラデーション＋drawStageBackdrop＋奥行きオーバーレイは、毎フレーム全描画すると
// 数百のパス操作＋グラデーション生成になり、60fps を維持できない。
// 雲・鳥・星・オーロラのアニメはゆっくりなため、3D背景と同じ条件
// (0.25s 経過 or カメラ 16px 移動 or ステージ切替) で描き直し、それ以外は
// オフスクリーンキャンバスを drawImage するだけにする。足場は動くため
// キャッシュせず毎フレーム描く。見た目は変わらない (視差の誤差は 2px 未満)。
// 入れ物は ctx に付ける (fix-check のハーネスは drawStage だけを抜き出すため、
// キャッシュの仕組みは drawStage 内に閉じる必要がある)。
type StageBgCacheEntry = { canvas: HTMLCanvasElement; stageId: string; t: number; camX: number; camY: number; scale: number; skyLift: number };

// V-1706-15/16: 背景描画へ渡す試合情報 (Ω形式・変形までの時間・残り時間・順位)。
// エンジンには触らず、描画側で stageForm (コンポーネントの state / サーバーの
// fighter:start) と試合スナップショットから組み立てる。
type StageBackdropInfo = {
  stageForm?: string | null;
  fightTime?: number;
  timeLeft?: number | null;
  ranks?: [number, number] | null;
  transformDisabled?: boolean;
  /** ドリーランドの風向き (エンジンの state.windDir。G-STAGE-NEW2)。 */
  windDir?: number;
  /** 風船 (エンジンの state.balloons。G-STAGE-NEW11)。 */
  balloons?: StageBalloon[];
};
// DRAWP-3: buildStageBackdropInfo は毎フレーム2回呼ばれるため、共有の
// 1オブジェクトを使い回してアロケーション (オブジェクト + ranks 配列) を
// 除去する。呼び出し元はどちらも同期的に読み取るだけ (drawStageBackdrop /
// updateBackground→drawLayer は同期呼出) なので、使い回しても値は変わらない。
const BACKDROP_RANKS_12: [number, number] = [1, 2];
const BACKDROP_RANKS_21: [number, number] = [2, 1];
const backdropInfoReuse: StageBackdropInfo = {};
function buildStageBackdropInfo(m: MatchState, stageForm: string | null): StageBackdropInfo {
  const a = m.fighters[0];
  const b = m.fighters[1];
  const aFirst = a.stocks !== b.stocks ? a.stocks > b.stocks : a.kos >= b.kos;
  backdropInfoReuse.stageForm = stageForm;
  backdropInfoReuse.fightTime = m.fightTime;
  backdropInfoReuse.timeLeft = m.timeLimit > 0 ? Math.max(0, m.timeLimit - m.fightTime) : null;
  backdropInfoReuse.ranks = aFirst ? BACKDROP_RANKS_12 : BACKDROP_RANKS_21;
  backdropInfoReuse.transformDisabled = m.transformDisabled;
  backdropInfoReuse.windDir = m.windDir;
  backdropInfoReuse.balloons = m.balloons;
  return backdropInfoReuse;
}
// V-1706-14: すま村の時間帯 (本体の時計に従う。本家 Smashville も内部時計)。
function villageTimeBand(): "dawn" | "day" | "dusk" | "night" {
  const h = new Date().getHours();
  if (h >= 5 && h < 7) return "dawn";
  if (h >= 7 && h < 17) return "day";
  if (h >= 17 && h < 19) return "dusk";
  return "night";
}
// V-1706-14: K.K. スライダーの出演 (本家: 土曜 19:30 設営・20:00-24:00 コンサート)。
function villageKK(): "none" | "setup" | "live" {
  const d = new Date();
  if (d.getDay() !== 6) return "none";
  const mins = d.getHours() * 60 + d.getMinutes();
  if (mins >= 20 * 60) return "live";
  if (mins >= 19 * 60 + 30) return "setup";
  return "none";
}
// DRAWP-T1 (重さ改善 2026-11-27): 時間帯は1時間、KK は1分単位でしか変わらない。
// 描画パスから毎フレーム new Date() されていたため、壁時計は最大1秒に1回だけ読む (見た目は同じ)。
let villageBandCacheAt = -1e9;
let villageBandCacheVal: "dawn" | "day" | "dusk" | "night" = "day";
function villageTimeBandCached(): "dawn" | "day" | "dusk" | "night" {
  const now = nowMs();
  if (now - villageBandCacheAt > 1000) { villageBandCacheAt = now; villageBandCacheVal = villageTimeBand(); }
  return villageBandCacheVal;
}
let villageKKCacheAt = -1e9;
let villageKKCacheVal: "none" | "setup" | "live" = "none";
function villageKKCached(): "none" | "setup" | "live" {
  const now = nowMs();
  if (now - villageKKCacheAt > 1000) { villageKKCacheAt = now; villageKKCacheVal = villageKK(); }
  return villageKKCacheVal;
}
// V-1706-15: 次の変形までの情報 (エンジンの transformFormAt と同じ式を描画側で
// 再計算する。基本形 60 秒 → 4 フォーム各 30 秒 → 基本形 60 秒 … の 180 秒周期)。
function nextTransformInfo(stageId: string, fightTime: number): { formId: string | null; inSec: number } | null {
  const tr = getStageCached(stageId).transform;
  if (!tr) return null;
  const cycleDur = tr.baseDur + tr.forms.reduce((s, f) => s + f.dur, 0);
  if (fightTime < tr.baseDur) return { formId: tr.forms[0].id, inSec: tr.baseDur - fightTime };
  const rem = (fightTime - tr.baseDur) % cycleDur;
  let acc = 0;
  for (let i = 0; i < tr.forms.length; i++) {
    const f = tr.forms[i];
    if (rem < acc + f.dur) {
      const next = tr.forms[i + 1];
      return next ? { formId: next.id, inSec: acc + f.dur - rem } : { formId: null, inSec: acc + f.dur - rem };
    }
    acc += f.dur;
  }
  // 基本形の区間 (変形後 60 秒): 次は forms[0]。
  return { formId: tr.forms[0].id, inSec: cycleDur - rem };
}
// V-1706-13: 獲得ゴールド (本家は試合後にゴールドがもらえる。額は非公開のため
// xcord の目安: 参加 5G + KO ごとに 10G + 勝利ボーナス 10G)。
function fighterGold(kos: number, isWinner: boolean): number {
  return 5 + kos * 10 + (isWinner ? 10 : 0);
}
// V-1706-13: 順位の月桂冠 (本家のリザルト画面: 1位の大きな数字に月桂冠が付く)。
function drawStage(ctx: CanvasRenderingContext2D, stageId: string, t: number, platforms?: StagePlatform[], camX: number = STAGE_W / 2, camY: number = 340, form?: string | null, acidY?: number, info?: StageBackdropInfo | null) {
  const stage = getStage(stageId);
  // 色味・CGラウンド: 暗いステージの背景持ち上げ（fix-check ハーネスが drawStage を
  // 単体で抜き出すため、テーブルは関数内に閉じる。外部 import・モジュール変数への
  // 参照はここに入れないこと）。
  const SKY_LIFT: Record<string, number> = { final: 1.15, stadium: 1.13, skyline: 1.09, forge: 1.08 };
  const VILLAGE_SKY_LIFT: Record<string, number> = { day: 1.0, dawn: 1.0, dusk: 1.0, night: 1.13 };
  const skyLift = stageId === "village" ? (VILLAGE_SKY_LIFT[villageTimeBand()] ?? 1.0) : (SKY_LIFT[stageId] ?? 1.0);
  // 動く足場は state.platforms (ライブ位置) を描く。未対応の古い状態では静的レイアウトにフォールバック。
  const live = platforms ?? stage.platforms;
  ctx.save();
  // 空＋背景画＋奥行きを描く (旧コードそのまま。キャッシュへの描き込みと直接描画で共用)。
  const drawSky = (ctx: CanvasRenderingContext2D): void => {
  // ステージごとの空グラデーション (テーマ3種では足りないため id で分ける)。
  const grad = ctx.createLinearGradient(0, 0, 0, STAGE_H);
  if (stageId === "harbor") {
    grad.addColorStop(0, "#2a1740");
    grad.addColorStop(0.45, "#7a3a5e");
    grad.addColorStop(0.75, "#e8734a");
    grad.addColorStop(1, "#3a1f3c");
  } else if (stageId === "skyline") {
    grad.addColorStop(0, "#060a24");
    grad.addColorStop(0.55, "#0e2a52");
    grad.addColorStop(1, "#123a5e");
  } else if (stageId === "forge") {
    grad.addColorStop(0, "#1a0805");
    grad.addColorStop(0.55, "#4a1408");
    grad.addColorStop(1, "#8a2a10");
  } else if (stageId === "battlefield" || stageId === "smallbattle") {
    // 小戦場の空も戦場と同一 (V-B3: 本家 Small Battlefield は戦場と全く同じ背景)。
    grad.addColorStop(0, "#3f8fd2");
    grad.addColorStop(0.5, "#7cc0ee");
    grad.addColorStop(1, "#cfeaff");
  } else if (stageId === "final") {
    grad.addColorStop(0, "#050308");
    grad.addColorStop(0.55, "#160a2e");
    grad.addColorStop(1, "#2a1048");
  } else if (stageId === "village") {
    // V-1706-14: すま村の空は時間帯で変わる (本家は内部時計の昼夜サイクル)。
    const band = villageTimeBand();
    if (band === "day") {
      grad.addColorStop(0, "#3f8fd2");
      grad.addColorStop(0.5, "#7cc0ee");
      grad.addColorStop(0.8, "#cfeaff");
      grad.addColorStop(1, "#e8f6ff");
    } else if (band === "dawn") {
      grad.addColorStop(0, "#7a6bb0");
      grad.addColorStop(0.5, "#e88aa0");
      grad.addColorStop(0.8, "#ffb36b");
      grad.addColorStop(1, "#ffe0b0");
    } else if (band === "night") {
      grad.addColorStop(0, "#060a24");
      grad.addColorStop(0.55, "#0e1a3a");
      grad.addColorStop(0.8, "#16224d");
      grad.addColorStop(1, "#0a0f26");
    } else {
      // 夕方 (既定。最もすま村らしい時間帯)。
      grad.addColorStop(0, "#2f3f7d");
      grad.addColorStop(0.5, "#b65f83");
      grad.addColorStop(0.78, "#ff9e5e");
      grad.addColorStop(1, "#ffdca8");
    }
  } else if (stageId === "stadium") {
    grad.addColorStop(0, "#0a0f26");
    grad.addColorStop(0.55, "#16224d");
    grad.addColorStop(1, "#0a0f26");
  } else if (stageId === "steps") {
    grad.addColorStop(0, "#2f7fc4");
    grad.addColorStop(0.55, "#7cc4ee");
    grad.addColorStop(1, "#e8f6ff");
  } else {
    grad.addColorStop(0, "#0d2a4a");
    grad.addColorStop(0.5, "#1c5b86");
    grad.addColorStop(1, "#0b1b2e");
  }
  ctx.fillStyle = grad;
  // カメラが引いたときにも画面端が透けないよう、ステージより広く塗る
  ctx.fillRect(-500, -400, STAGE_W + 1000, STAGE_H + 800);

  // ステージごとの背景画 (視差つきの遠景・中景)。
  drawStageBackdrop(ctx, stageId, t, camX, camY, form, acidY, info);

  // 背景全体を少し暗くしてファイターを浮かせる (足場はこの後に描くので影響しない)。
  // 奥行き: 遠い空は薄く霞ませ、近い下部は少し濃くする (遠近感)。やりすぎない濃さに留める。
  const depth = ctx.createLinearGradient(0, -400, 0, STAGE_H + 800);
  if (stage.theme === "dusk" || stage.theme === "ember") {
    // 色味・CGラウンド: 暗いステージは遠景の霞みを強め、下部の暗転を弱めて足元を見やすくする。
    depth.addColorStop(0, "rgba(200,220,255,0.16)");
    depth.addColorStop(0.45, "rgba(8,6,20,0.10)");
    depth.addColorStop(1, "rgba(8,6,20,0.18)");
  } else {
    depth.addColorStop(0, "rgba(200,220,255,0.10)");
    depth.addColorStop(0.45, "rgba(8,6,20,0.10)");
    depth.addColorStop(1, "rgba(8,6,20,0.30)");
  }
  ctx.fillStyle = depth;
  ctx.fillRect(-500, -400, STAGE_W + 1000, STAGE_H + 800);
  };
  // 背景キャッシュ: 空＋背景画＋奥行きは 0.1s / カメラ16px / ステージ切替で
  // 描き直し、それ以外はオフスクリーンキャンバスを drawImage するだけ。
  // Node (fix-check ハーネス) では document が無いためキャッシュせず直接描く。
  const holder = ctx as unknown as { __stageBgCache?: StageBgCacheEntry };
  const canCache = typeof document !== "undefined" && ctx.canvas != null && typeof ctx.drawImage === "function";
  if (!canCache) {
    if (skyLift !== 1) ctx.filter = `brightness(${skyLift})`;
    drawSky(ctx);
    if (skyLift !== 1) ctx.filter = "none";
  } else {
    const scale = Math.max(0.1, ctx.canvas.width / STAGE_W);
    const cached = holder.__stageBgCache;
    // DRAWP-2: 時間ルールを 0.1s -> 0.25s に。3D の遠・中層と同じ間隔。
    // 雲は 8-14px/s なので 0.25s でも 2-3.5px の段差で視認できず、
    // アイドル時の再描画は 10回/s -> 4回/s になる。カメラ16px ルールは不変。
    const stale =
      !cached || cached.stageId !== stageId || cached.scale !== scale ||
      cached.skyLift !== skyLift ||
      t < cached.t || t - cached.t >= 0.25 ||
      Math.abs(camX - cached.camX) >= 16 || Math.abs(camY - cached.camY) >= 16;
    if (stale) {
      let canvas = cached?.canvas;
      if (!canvas) canvas = document.createElement("canvas");
      const w = Math.max(1, Math.round(STAGE_W * scale));
      const h = Math.max(1, Math.round(STAGE_H * scale));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      const bctx = canvas.getContext("2d");
      if (!bctx) {
        if (skyLift !== 1) ctx.filter = `brightness(${skyLift})`;
        drawSky(ctx);
        if (skyLift !== 1) ctx.filter = "none";
      } else {
        // キャッシュはカメラ中心 (camX, camY) を中心とする 1280x720 のワールド窓。
        bctx.setTransform(scale, 0, 0, scale, scale * (STAGE_W / 2 - camX), scale * (STAGE_H / 2 - camY));
        // PERF (重さ対策 2026-12-07): 空の持ち上げ (brightness) はキャッシュ作成時に
        // 焼き込む。従来は毎フレームの blit に ctx.filter を掛けており、暗いステージ
        // (final/stadium/skyline/forge/すま村の夜) で毎フレーム filtered drawImage に
        // なっていた。brightness は RGB の定数倍で source-over 合成と可換のため、
        // 焼き込み後の画素は従来と同一 (丸め誤差のみ)。
        if (skyLift !== 1) bctx.filter = `brightness(${skyLift})`;
        drawSky(bctx);
        if (skyLift !== 1) bctx.filter = "none";
        holder.__stageBgCache = { canvas, stageId, t, camX, camY, scale, skyLift };
        ctx.drawImage(canvas, camX - STAGE_W / 2, camY - STAGE_H / 2, STAGE_W, STAGE_H);
      }
    } else {
      // PERF: brightness はキャッシュに焼き込み済みのため blit は filter なし。
      ctx.drawImage(cached.canvas, camX - STAGE_W / 2, camY - STAGE_H / 2, STAGE_W, STAGE_H);
    }
  }

  // 足場の素材 (V-S5: ステージごとに変える。本家の足場は石・草・木・金属など様々)。
  const plat = (oneWay: boolean): { fill: string; stroke: string; lw: number } => {
    switch (stageId) {
      case "harbor": // 桟橋の木材。
        return oneWay
          ? { fill: "rgba(164,116,64,0.95)", stroke: "rgba(106,69,38,0.9)", lw: 3 }
          : { fill: "rgba(74,52,40,0.97)", stroke: "rgba(42,30,20,0.9)", lw: 4 };
      case "skyline": // 浮島の岩＋草。
        return oneWay
          ? { fill: "rgba(96,146,74,0.95)", stroke: "rgba(58,96,44,0.9)", lw: 3 }
          : { fill: "rgba(90,70,50,0.97)", stroke: "rgba(50,38,26,0.9)", lw: 4 };
      case "forge": // 鉄板＋溶岩の縁。
        return oneWay
          ? { fill: "rgba(96,44,24,0.95)", stroke: "rgba(255,123,36,0.7)", lw: 3 }
          : { fill: "rgba(42,26,22,0.97)", stroke: "rgba(255,123,36,0.65)", lw: 4 };
      case "battlefield": // 石＋草。
        return oneWay
          ? { fill: "rgba(122,122,134,0.95)", stroke: "rgba(58,58,68,0.9)", lw: 3 }
          : { fill: "rgba(106,106,114,0.97)", stroke: "rgba(58,58,68,0.9)", lw: 4 };
      case "final": // 虚空の金属＋光る縁 (すり抜け足場なし)。
        return { fill: "rgba(26,20,48,0.97)", stroke: "rgba(103,232,249,0.8)", lw: 4 };
      case "smallbattle": // 戦場より少し濃い石。
        return oneWay
          ? { fill: "rgba(104,104,116,0.95)", stroke: "rgba(48,48,58,0.9)", lw: 3 }
          : { fill: "rgba(86,86,96,0.97)", stroke: "rgba(48,48,58,0.9)", lw: 4 };
      case "village": // 木と草 (本家スマッシュビレッジの浮島)。
        return oneWay
          ? { fill: "rgba(200,155,98,0.97)", stroke: "rgba(138,95,48,0.9)", lw: 3 }
          : { fill: "rgba(122,74,48,0.97)", stroke: "rgba(90,53,32,0.9)", lw: 4 };
      case "stadium": // スタジアムのコンクリート。
        return oneWay
          ? { fill: "rgba(200,205,220,0.95)", stroke: "rgba(138,144,168,0.9)", lw: 3 }
          : { fill: "rgba(216,220,232,0.97)", stroke: "rgba(138,144,168,0.9)", lw: 4 };
      case "steps": // 段差の岩。
        return oneWay
          ? { fill: "rgba(140,120,95,0.95)", stroke: "rgba(74,62,48,0.9)", lw: 3 }
          : { fill: "rgba(122,106,88,0.97)", stroke: "rgba(74,62,48,0.9)", lw: 4 };
      default:
        return oneWay
          ? { fill: "rgba(140,190,255,0.22)", stroke: "rgba(190,225,255,0.75)", lw: 3 }
          : { fill: "rgba(22,18,44,0.95)", stroke: "rgba(150,170,255,0.5)", lw: 4 };
    }
  };
  for (const p of live) {
    const r = 14;
    ctx.beginPath();
    ctx.moveTo(p.x + r, p.y);
    ctx.lineTo(p.x + p.w - r, p.y);
    ctx.quadraticCurveTo(p.x + p.w, p.y, p.x + p.w, p.y + r);
    ctx.lineTo(p.x + p.w, p.y + p.h - r);
    ctx.quadraticCurveTo(p.x + p.w, p.y + p.h, p.x + p.w - r, p.y + p.h);
    ctx.lineTo(p.x + r, p.y + p.h);
    ctx.quadraticCurveTo(p.x, p.y + p.h, p.x, p.y + p.h - r);
    ctx.lineTo(p.x, p.y + r);
    ctx.quadraticCurveTo(p.x, p.y, p.x + r, p.y);
    ctx.closePath();
    const ps = plat(p.oneWay);
    ctx.fillStyle = ps.fill;
    ctx.fill();
    ctx.strokeStyle = ps.stroke;
    ctx.lineWidth = ps.lw;
    ctx.stroke();
    // 厚み (疑似3D): 上面から下へ暗くなる側面グラデーションと、上面の縁の細いハイライト。
    // fill/stroke 後もパスは残っているのでそのまま clip できる。
    ctx.save();
    ctx.clip();
    const side = ctx.createLinearGradient(0, p.y, 0, p.y + p.h);
    side.addColorStop(0, "rgba(255,255,255,0.06)");
    side.addColorStop(0.25, "rgba(0,0,0,0)");
    side.addColorStop(1, "rgba(0,0,0,0.38)");
    ctx.fillStyle = side;
    ctx.fillRect(p.x, p.y, p.w, p.h);
    ctx.fillStyle = "rgba(255,255,255,0.30)";
    ctx.fillRect(p.x, p.y, p.w, 2.5);
    ctx.restore();
    // 足場の質感 (V-S5: ステージごとに描き分ける。clip 済みのパス内に収める)。
    ctx.save();
    ctx.clip();
    if (stageId === "village") {
      // すま村: 主足場は草の浮島 (草＋土の斑点)、すり抜け足場は木の板 (板目)。
      if (!p.oneWay) {
        ctx.fillStyle = "#69a84f";
        ctx.fillRect(p.x + 6, p.y, p.w - 12, 9);
        ctx.fillStyle = "#8fce6e";
        for (let gx = p.x + 16; gx < p.x + p.w - 12; gx += 46) {
          ctx.beginPath();
          ctx.moveTo(gx, p.y + 9);
          ctx.lineTo(gx + 4, p.y - 3);
          ctx.lineTo(gx + 8, p.y + 9);
          ctx.closePath();
          ctx.fill();
        }
        ctx.fillStyle = "rgba(0,0,0,0.25)";
        for (let sx = p.x + 30; sx < p.x + p.w - 20; sx += 90) {
          ctx.fillRect(sx, p.y + 26, 10, 6);
          ctx.fillRect(sx + 34, p.y + 60, 12, 7);
        }
      } else {
        ctx.strokeStyle = "rgba(90,60,30,0.8)";
        ctx.lineWidth = 2;
        for (let sx = p.x + p.w / 3; sx < p.x + p.w - 4; sx += p.w / 3) {
          ctx.beginPath();
          ctx.moveTo(sx, p.y + 3);
          ctx.lineTo(sx, p.y + p.h - 3);
          ctx.stroke();
        }
        ctx.fillStyle = "rgba(255,235,200,0.35)";
        ctx.fillRect(p.x + 6, p.y, p.w - 12, 2);
      }
    } else if (stageId === "harbor") {
      // 桟橋の板目。
      ctx.strokeStyle = "rgba(40,26,16,0.7)";
      ctx.lineWidth = 2;
      for (let lx = p.x + p.w / 4; lx < p.x + p.w - 4; lx += p.w / 4) {
        ctx.beginPath();
        ctx.moveTo(lx, p.y + 3);
        ctx.lineTo(lx, p.y + p.h - 3);
        ctx.stroke();
      }
      if (!p.oneWay) {
        ctx.strokeStyle = "rgba(255,200,120,0.25)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(p.x + 6, p.y + p.h / 2);
        ctx.lineTo(p.x + p.w - 6, p.y + p.h / 2);
        ctx.stroke();
      }
    } else if (stageId === "skyline" || stageId === "battlefield" || stageId === "smallbattle" || stageId === "steps") {
      // 草の生えた足場 (上面の草の帯)。
      ctx.fillStyle = stageId === "smallbattle" ? "#5d9151" : stageId === "steps" ? "#6a9e52" : "#69a84f";
      ctx.fillRect(p.x + 6, p.y, p.w - 12, 9);
      ctx.fillStyle = "#8fce6e";
      for (let gx = p.x + 16; gx < p.x + p.w - 12; gx += 52) {
        ctx.beginPath();
        ctx.moveTo(gx, p.y + 9);
        ctx.lineTo(gx + 4, p.y - 3);
        ctx.lineTo(gx + 8, p.y + 9);
        ctx.closePath();
        ctx.fill();
      }
      if (!p.oneWay && (stageId === "battlefield" || stageId === "smallbattle")) {
        // 石の斑点。
        ctx.fillStyle = "rgba(0,0,0,0.2)";
        for (let sx = p.x + 30; sx < p.x + p.w - 20; sx += 110) {
          ctx.fillRect(sx, p.y + 30, 12, 8);
          ctx.fillRect(sx + 40, p.y + 70, 10, 6);
        }
      }
      if (!p.oneWay && stageId === "steps") {
        // 地層の縞。
        ctx.fillStyle = "rgba(0,0,0,0.22)";
        ctx.fillRect(p.x, p.y + p.h * 0.45, p.w, 4);
        ctx.fillRect(p.x, p.y + p.h * 0.7, p.w, 4);
      }
    } else if (stageId === "forge") {
      // 溶岩の亀裂 (脈打つ光)。
      ctx.globalAlpha = 0.5 + 0.3 * Math.sin(t * 2 + p.x * 0.01);
      ctx.strokeStyle = "#ff8c2e";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(p.x + p.w * 0.25, p.y + 6);
      ctx.lineTo(p.x + p.w * 0.35, p.y + p.h * 0.5);
      ctx.lineTo(p.x + p.w * 0.3, p.y + p.h - 6);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(p.x + p.w * 0.65, p.y + 6);
      ctx.lineTo(p.x + p.w * 0.6, p.y + p.h * 0.55);
      ctx.lineTo(p.x + p.w * 0.72, p.y + p.h - 6);
      ctx.stroke();
      ctx.globalAlpha = 1;
      // 鋲。
      ctx.fillStyle = "rgba(255,180,100,0.5)";
      for (let rx = p.x + 14; rx < p.x + p.w - 10; rx += 60) {
        ctx.beginPath();
        ctx.arc(rx, p.y + 8, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (stageId === "final") {
      // 終点の光る縁とグリッド。
      ctx.fillStyle = "rgba(103,232,249,0.85)";
      ctx.fillRect(p.x + 6, p.y, p.w - 12, 2.5);
      ctx.strokeStyle = "rgba(103,232,249,0.25)";
      ctx.lineWidth = 1.5;
      for (let gx = p.x + 40; gx < p.x + p.w - 10; gx += 80) {
        ctx.beginPath();
        ctx.moveTo(gx, p.y + 6);
        ctx.lineTo(gx, p.y + p.h - 4);
        ctx.stroke();
      }
    } else if (stageId === "stadium") {
      // スタジアムのライン (上面のカラーストライプ)。
      ctx.fillStyle = "#e8443a";
      ctx.fillRect(p.x + 6, p.y, p.w - 12, 5);
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.fillRect(p.x + 6, p.y + 5, p.w - 12, 2);
    }
    ctx.restore();
    // 崖の出っ張り (本家式: ステージ端は少し張り出し、つかまる部分が分かる)。
    // すり抜け足場 (oneWay) には付けない (崖つかまりは実足場だけ)。
    if (!p.oneWay) {
      ctx.fillStyle = "rgba(0,0,0,0.35)";
      ctx.fillRect(p.x - 3, p.y + 4, 14, 10);
      ctx.fillRect(p.x + p.w - 11, p.y + 4, 14, 10);
      ctx.fillStyle = "rgba(255,255,255,0.35)";
      ctx.fillRect(p.x - 3, p.y + 4, 14, 2);
      ctx.fillRect(p.x + p.w - 11, p.y + 4, 14, 2);
    }
  }
  // ブリンスタの酸 (196Z3 6-10 P2。足場の上に描く: 上昇した酸は主足場を覆う。
  // 背景画側にも同じ帯を描く (3D 背景用)。ここは 2D の足場覆い用)。
  if (stageId === "forge" && acidY != null && acidY < 668) {
    ctx.save();
    ctx.fillStyle = "rgba(220,70,10,0.92)";
    ctx.fillRect(-500, acidY, STAGE_W + 1000, 828 - acidY);
    ctx.fillStyle = "rgba(255,160,50,0.95)";
    ctx.fillRect(-500, acidY, STAGE_W + 1000, 5);
    ctx.restore();
  }
  ctx.restore();
}

// V-1706-15: 変形シンボル (電気＝稲妻、氷＝雪の結晶、地面＝山、飛行＝雲、基本形＝モンスターボール)。
function drawTransformSymbol(ctx: CanvasRenderingContext2D, x: number, y: number, formId: string | null, size: number): void {
  ctx.save();
  ctx.translate(x, y);
  if (formId === "electric") {
    // 稲妻。
    ctx.fillStyle = "#ffe066";
    ctx.beginPath();
    ctx.moveTo(6, -size);
    ctx.lineTo(-10, 4);
    ctx.lineTo(-1, 4);
    ctx.lineTo(-6, size);
    ctx.lineTo(10, -4);
    ctx.lineTo(1, -4);
    ctx.closePath();
    ctx.fill();
  } else if (formId === "ice") {
    // 雪の結晶 (6 本の線)。
    ctx.strokeStyle = "#bfe8ff";
    ctx.lineWidth = 3;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * size * 0.8, Math.sin(a) * size * 0.8);
      ctx.stroke();
    }
  } else if (formId === "ground") {
    // 山 (三角＋雪帽子)。
    ctx.fillStyle = "#a08568";
    ctx.beginPath();
    ctx.moveTo(-size, size * 0.7);
    ctx.lineTo(0, -size);
    ctx.lineTo(size, size * 0.7);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(-size * 0.3, -size * 0.4);
    ctx.lineTo(0, -size);
    ctx.lineTo(size * 0.3, -size * 0.4);
    ctx.lineTo(0, -size * 0.15);
    ctx.closePath();
    ctx.fill();
  } else if (formId === "flying") {
    // 雲。
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.ellipse(-size * 0.4, size * 0.2, size * 0.5, size * 0.35, 0, 0, Math.PI * 2);
    ctx.ellipse(size * 0.4, size * 0.2, size * 0.5, size * 0.35, 0, 0, Math.PI * 2);
    ctx.ellipse(0, -size * 0.2, size * 0.6, size * 0.4, 0, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // モンスターボール (基本形に戻るとき)。
    ctx.beginPath();
    ctx.arc(0, 0, size * 0.7, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = "#e8443a";
    ctx.fillRect(-size, -size, size * 2, size);
    ctx.fillStyle = "#f5f5f5";
    ctx.fillRect(-size, 0, size * 2, size);
    ctx.fillStyle = "#22222e";
    ctx.fillRect(-size, -3, size * 2, 6);
    ctx.beginPath();
    ctx.arc(0, 0, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#f5f5f5";
    ctx.beginPath();
    ctx.arc(0, 0, 5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
function drawStageBackdrop(ctx: CanvasRenderingContext2D, stageId: string, t: number, camX: number, camY: number, form?: string | null, acidY?: number, info?: StageBackdropInfo | null) {
  // form: PS2 の変形フォーム (ground/ice/electric/flying。196Z3 6-7 P1)。
  // acidY: ブリンスタの酸の水面 y (196Z3 6-10 P2。null または 668 なら平常)。
  // 視差: カメラの動きに対し、遠い層ほどゆっくり動く (0.15=遠景、0.35=中景、0.6=近景)。
  // 描画はワールド座標なので、base + (cam - 基準) * (1 - f) と置くと画面上では f 倍の速さで動く。
  const px = (base: number, f: number) => base + (camX - STAGE_W / 2) * (1 - f);
  const py = (base: number, f: number) => base + (camY - 340) * (1 - f) * 0.6;
  // G-STAGE-NEW11: 風船 (すま村・タウンアンドシティ)。小さな赤い風船が漂う。
  // エンジンの state.balloons を描く (割れ判定はエンジン側)。見た目のみ。
  if (info?.balloons) {
    for (const b of info.balloons) {
      const bx = px(b.x, 1);
      const by = py(b.y + Math.sin(t * 1.5 + b.id) * 4, 1);
      ctx.save();
      ctx.fillStyle = "rgba(220,40,50,0.95)";
      ctx.beginPath();
      ctx.ellipse(bx, by, 20, 25, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.5)";
      ctx.beginPath();
      ctx.ellipse(bx - 7, by - 9, 5, 8, -0.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(220,40,50,0.95)";
      ctx.beginPath();
      ctx.moveTo(bx - 5, by + 24);
      ctx.lineTo(bx + 5, by + 24);
      ctx.lineTo(bx, by + 31);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "rgba(240,240,240,0.8)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bx, by + 31);
      ctx.quadraticCurveTo(bx + 6, by + 44, bx - 2, by + 56);
      ctx.stroke();
      ctx.restore();
    }
  }

  const wrap = (v: number, lo: number, hi: number) => {
    const w = hi - lo;
    return ((((v - lo) % w) + w) % w) + lo;
  };
  // 雲: 3つの楕円を重ねたふわっとした塊。
  const cloud = (x: number, y: number, s: number, alpha: number) => {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.ellipse(x, y, 52 * s, 18 * s, 0, 0, Math.PI * 2);
    ctx.ellipse(x - 30 * s, y + 6 * s, 34 * s, 13 * s, 0, 0, Math.PI * 2);
    ctx.ellipse(x + 32 * s, y + 5 * s, 36 * s, 14 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };
  // 星空: きらめく点。yMax より上に散らす。
  const stars = (n: number, yMax: number, alpha: number) => {
    ctx.save();
    for (let i = 0; i < n; i++) {
      const x = bgHash(i, 3) * 1500 - 110;
      const y = bgHash(i, 7) * yMax;
      const tw = 0.55 + 0.45 * Math.sin(t * 2 + i * 1.3);
      ctx.globalAlpha = alpha * tw;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(x, y, 0.8 + bgHash(i, 11) * 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };
  // 鳥: 小さな「く」の字を2羽分。
  const birds = (n: number, yBase: number, speed: number) => {
    ctx.save();
    ctx.strokeStyle = "rgba(20,18,38,0.7)";
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    for (let i = 0; i < n; i++) {
      const x = wrap(120 + i * 430 + t * speed, -80, 1400);
      const y = yBase + Math.sin(t * 0.7 + i * 2.1) * 14 + i * 26;
      const flap = Math.sin(t * 7 + i * 3) * 4;
      ctx.beginPath();
      ctx.moveTo(x - 10, y + flap);
      ctx.quadraticCurveTo(x - 3, y - 5, x, y);
      ctx.quadraticCurveTo(x + 3, y - 5, x + 10, y + flap);
      ctx.stroke();
    }
    ctx.restore();
  };
  // 丘のシルエット: サイン波のうねりで2層。
  const hills = (baseY: number, amp: number, color: string, f: number, phase: number) => {
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-500, 720);
    for (let x = -500; x <= 1800; x += 40) {
      const wx = px(x, f);
      ctx.lineTo(wx, py(baseY, f) + Math.sin((x + phase) * 0.004) * amp + Math.sin((x + phase) * 0.011) * amp * 0.4);
    }
    ctx.lineTo(1800, 720);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  // 小戦場も戦場と同一の背景 (V-B3: 本家 Small Battlefield は戦場と全く同じ背景)。
  if (stageId === "battlefield" || stageId === "smallbattle") {
    // 戦場: 明るい青空、日食、漂う雲、遠くの浮遊遺跡・岩山・石のアーチ・滝。
    // 日食 (本家の戦場の象徴。太陽が月に覆われ、コロナが光る)。
    // V-1706-17: 日食は定期的 (約 45 秒周期で月が左から右へ横切り、覆われると
    // 暗くなる。本家の明暗は昼夜サイクルではなく日食によるもの)。
    const eclipsePh = (((t % 45) + 45) % 45) / 45;
    const eclipseCover = Math.max(0, 1 - Math.abs(eclipsePh - 0.5) * 4);
    const ex = px(640, 0.15);
    const ey = py(105, 0.15);
    const corona = ctx.createRadialGradient(ex, ey, 26, ex, ey, 92);
    corona.addColorStop(0, `rgba(255,240,180,${0.35 + eclipseCover * 0.5})`);
    corona.addColorStop(0.35, `rgba(255,210,120,${0.15 + eclipseCover * 0.2})`);
    corona.addColorStop(1, "rgba(255,210,120,0)");
    ctx.save();
    ctx.fillStyle = corona;
    ctx.beginPath();
    ctx.arc(ex, ey, 92, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff3b0";
    ctx.beginPath();
    ctx.arc(ex, ey, 34, 0, Math.PI * 2);
    ctx.fill();
    // 月が左から右へ横切り、覆うほど太陽を隠す (中央でほぼ皆既日食)。
    ctx.fillStyle = "#1a1426";
    ctx.beginPath();
    ctx.arc(ex - 70 + eclipsePh * 140, ey - 9, 30, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    // V-1706-17: オーロラは本家にない要素のため削除する。
    cloud(wrap(200 + t * 12, -260, 1560), 150, 1.1, 0.85);
    cloud(wrap(700 + t * 9, -260, 1560), 90, 0.9, 0.75);
    cloud(wrap(1150 + t * 14, -260, 1560), 210, 1.3, 0.8);
    // 浮遊遺跡: 欠けた柱の立つ浮き岩 (遠景)。
    for (let i = 0; i < 3; i++) {
      const bx = px(180 + i * 480, 0.15);
      const by = py(250 + (i % 2) * 90, 0.15) + Math.sin(t * 0.5 + i * 2) * 6;
      ctx.save();
      ctx.fillStyle = "rgba(88,78,130,0.85)";
      ctx.beginPath();
      ctx.moveTo(bx - 70, by);
      ctx.lineTo(bx + 70, by);
      ctx.lineTo(bx + 46, by + 26);
      ctx.lineTo(bx - 46, by + 26);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "rgba(120,110,160,0.9)";
      ctx.fillRect(bx - 34, by - 52, 14, 52);
      ctx.fillRect(bx + 8, by - 34, 14, 34);
      ctx.fillRect(bx - 40, by - 60, 26, 10);
      ctx.restore();
    }
    birds(2, 120, 10);
    // 岩山と草木 (遠景の下部。浮遊遺跡の下にそびえる岩)。
    for (const side of [0, 1]) {
      const cx0 = px(side === 0 ? 90 : 1190, 0.25);
      const cy0 = py(640, 0.25);
      ctx.save();
      ctx.fillStyle = "rgba(96,88,120,0.9)";
      ctx.beginPath();
      ctx.moveTo(cx0 - 110, cy0 + 90);
      ctx.lineTo(cx0 - 70, cy0 - 70);
      ctx.lineTo(cx0 - 20, cy0 - 110);
      ctx.lineTo(cx0 + 30, cy0 - 60);
      ctx.lineTo(cx0 + 80, cy0 - 96);
      ctx.lineTo(cx0 + 120, cy0 + 90);
      ctx.closePath();
      ctx.fill();
      // 岩の上の草と小さな木。
      ctx.fillStyle = "rgba(90,160,80,0.9)";
      ctx.beginPath();
      ctx.ellipse(cx0 - 20, cy0 - 108, 34, 10, 0, 0, Math.PI * 2);
      ctx.ellipse(cx0 + 70, cy0 - 94, 26, 8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(70,50,36,0.95)";
      ctx.fillRect(cx0 - 46, cy0 - 148, 7, 44);
      ctx.fillStyle = "rgba(60,140,70,0.95)";
      ctx.beginPath();
      ctx.arc(cx0 - 42, cy0 - 158, 20, 0, Math.PI * 2);
      ctx.arc(cx0 - 58, cy0 - 146, 13, 0, Math.PI * 2);
      ctx.arc(cx0 - 28, cy0 - 146, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    // 石のアーチ (遺跡の門。中央やや左の遠景)。
    ctx.save();
    const ax = px(330, 0.35);
    const ay = py(560, 0.35);
    ctx.strokeStyle = "rgba(110,100,140,0.9)";
    ctx.lineWidth = 18;
    ctx.beginPath();
    ctx.arc(ax, ay - 150, 40, Math.PI, 0);
    ctx.stroke();
    ctx.fillStyle = "rgba(110,100,140,0.9)";
    ctx.fillRect(ax - 49, ay - 150, 18, 150);
    ctx.fillRect(ax + 31, ay - 150, 18, 150);
    ctx.fillStyle = "rgba(90,160,80,0.9)";
    ctx.beginPath();
    ctx.ellipse(ax, ay - 198, 42, 9, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    // V-1706-17: 破れたスマブラ旗 (本家: 遠くに少し破れたスマブラのロゴ入り旗が
    // はためく)。左の浮遊遺跡の柱に立てる。旗は赤地に白いスマブラマーク
    // (円＋十字)、破れはギザギザの縁で表す。風ではためく。
    ctx.save();
    const flagX = px(180, 0.15);
    const flagY = py(198, 0.15) + Math.sin(t * 0.5) * 6;
    ctx.strokeStyle = "rgba(90,80,120,0.95)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(flagX, flagY + 52);
    ctx.lineTo(flagX, flagY - 34);
    ctx.stroke();
    const wave = Math.sin(t * 2.2) * 4;
    ctx.fillStyle = "#e8443a";
    ctx.beginPath();
    ctx.moveTo(flagX, flagY - 34);
    ctx.lineTo(flagX + 44, flagY - 30 + wave);
    ctx.lineTo(flagX + 38, flagY - 22 + wave);
    ctx.lineTo(flagX + 46, flagY - 14 + wave);
    ctx.lineTo(flagX + 36, flagY - 6 + wave);
    ctx.lineTo(flagX, flagY - 4);
    ctx.closePath();
    ctx.fill();
    // スマブラマーク (白い円＋十字)。
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(flagX + 20, flagY - 19 + wave * 0.5, 7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(flagX + 20, flagY - 26 + wave * 0.5);
    ctx.lineTo(flagX + 20, flagY - 12 + wave * 0.5);
    ctx.moveTo(flagX + 13, flagY - 19 + wave * 0.5);
    ctx.lineTo(flagX + 27, flagY - 19 + wave * 0.5);
    ctx.stroke();
    ctx.restore();
    // 滝 (左の浮遊遺跡から流れ落ちる。筋が流れて見える)。
    ctx.save();
    const wx = px(180, 0.15);
    for (let k = 0; k < 6; k++) {
      const wy = 300 + ((t * 110 + k * 48) % 250);
      ctx.globalAlpha = 0.5 - (wy - 300) / 500;
      ctx.fillStyle = "#bfe8ff";
      ctx.fillRect(wx - 8 + (k % 2) * 10, py(wy, 0.15), 4, 30);
    }
    ctx.restore();
    // V-2201-NEW5: 右の氷の破片・下部の巨大な氷・背景の滝を追加 (本家 SmashWiki
    // 「Battlefield (SSBU)」: 右に氷の破片、下部に岩に囲まれた巨大なギザギザの氷、
    // 背景に遺跡と滝。左の滝は既にあったため、中央・右の滝を追加する)。
    // 右の氷の破片 (右の岩山の手前に突き立つ氷柱群)。
    ctx.save();
    const shardX = px(1150, 0.35);
    const shardY = py(560, 0.35);
    ctx.fillStyle = "rgba(190,230,255,0.9)";
    const shards: Array<[number, number, number]> = [[-40, 90, 26], [-8, 130, 34], [28, 96, 24], [58, 66, 18]];
    for (const [ox, h, w] of shards) {
      ctx.beginPath();
      ctx.moveTo(shardX + ox - w / 2, shardY);
      ctx.lineTo(shardX + ox, shardY - h);
      ctx.lineTo(shardX + ox + w / 2, shardY);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    for (const [ox, h, w] of shards) {
      ctx.beginPath();
      ctx.moveTo(shardX + ox - w / 6, shardY - h * 0.15);
      ctx.lineTo(shardX + ox, shardY - h);
      ctx.lineTo(shardX + ox + w / 6, shardY - h * 0.15);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    // 下部の巨大な氷 (主足場の下。岩に囲まれたギザギザの氷塊)。
    ctx.save();
    const iceCx = px(640, 0.35);
    const iceTop = py(640, 0.35);
    ctx.fillStyle = "rgba(96,88,120,0.9)";
    ctx.beginPath();
    ctx.moveTo(iceCx - 210, iceTop + 90);
    ctx.lineTo(iceCx - 170, iceTop + 10);
    ctx.lineTo(iceCx - 120, iceTop + 60);
    ctx.lineTo(iceCx - 60, iceTop + 90);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(iceCx + 210, iceTop + 90);
    ctx.lineTo(iceCx + 170, iceTop + 10);
    ctx.lineTo(iceCx + 120, iceTop + 60);
    ctx.lineTo(iceCx + 60, iceTop + 90);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "rgba(190,230,255,0.92)";
    ctx.beginPath();
    ctx.moveTo(iceCx - 150, iceTop + 90);
    ctx.lineTo(iceCx - 130, iceTop - 30);
    ctx.lineTo(iceCx - 80, iceTop + 10);
    ctx.lineTo(iceCx - 40, iceTop - 55);
    ctx.lineTo(iceCx + 10, iceTop + 5);
    ctx.lineTo(iceCx + 60, iceTop - 40);
    ctx.lineTo(iceCx + 110, iceTop + 15);
    ctx.lineTo(iceCx + 150, iceTop - 20);
    ctx.lineTo(iceCx + 160, iceTop + 90);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.7)";
    ctx.beginPath();
    ctx.moveTo(iceCx - 130, iceTop - 30);
    ctx.lineTo(iceCx - 80, iceTop + 10);
    ctx.lineTo(iceCx - 110, iceTop + 10);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    // 背景の滝を追加 (中央の浮遊遺跡・右の岩山から。左の滝と同じ流れる筋)。
    ctx.save();
    const falls: Array<[number, number, number]> = [[660, 340, 0.15], [1190, 480, 0.25]];
    for (const [fx, fy0, fpar] of falls) {
      const fx0 = px(fx, fpar);
      for (let k = 0; k < 5; k++) {
        const wy = fy0 + ((t * 90 + k * 52) % 220);
        ctx.globalAlpha = 0.45 - (wy - fy0) / 500;
        ctx.fillStyle = "#bfe8ff";
        ctx.fillRect(fx0 - 6 + (k % 2) * 8, py(wy, fpar), 3, 26);
      }
    }
    ctx.restore();
    // V-1706-17: 日食による明暗 (覆われている間は背景全体が少し暗くなる。
    // ファイターは描画順の都合で暗くならない)。
    if (eclipseCover > 0.02) {
      ctx.save();
      ctx.globalAlpha = eclipseCover * 0.22;
      ctx.fillStyle = "#0a1030";
      ctx.fillRect(-500, -400, STAGE_W + 1000, STAGE_H + 800);
      ctx.restore();
    }
  } else if (stageId === "final") {
    // 終点: 暗い虚空、縦の光の柱、はるか下の光るグリッド、漂う粒子。
    stars(50, 300, 0.8);
    // 背景の遷移 (V-1706-16-R: 本家 SSBU の終点は 3 つの星雲を巡る。
    // (1) クリーム色＋ブラックホール (2) 緑＋サイケな結晶 (3) オレンジの炎＋
    // 青い雲に部分的に覆われる。各 30 秒で 5 秒のクロスフェード、90 秒周期。
    // 読み込みごとに開始する星雲が異なる。Ω化は通常形態と同一で遷移あり
    // (旧: 銀河→地球＋太陽の 90 秒、Ω化は遷移なし。誤りだった)。
    const cycle = ((t + FINAL_NEBULA_START) % 90 + 90) % 90;
    const ramp = (x: number, a: number, b: number) => {
      const s = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return s * s * (3 - 2 * s);
    };
    // フェーズ開始からの経過 (0〜90) で不透明度を決める。開始から 25 秒は
    // 全開、25〜30 秒でフェードアウト、85〜90 秒で次フェーズへフェードイン。
    const phaseAlpha = (start: number) => {
      const lt = (((cycle - start) % 90) + 90) % 90;
      if (lt < 25) return 1;
      if (lt < 30) return 1 - ramp(lt, 25, 30);
      if (lt < 85) return 0;
      return ramp(lt, 85, 90);
    };
    const nebCream = phaseAlpha(0);
    const nebGreen = phaseAlpha(30);
    const nebFire = phaseAlpha(60);
    const nebWash = (x: number, y: number, r: number, c: string) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, c);
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    };
    // (1) クリーム色の星雲＋ブラックホール。
    if (nebCream > 0.01) {
      ctx.save();
      ctx.globalAlpha = nebCream;
      nebWash(px(640, 0.15), py(300, 0.15), 480, "rgba(245,230,200,0.30)");
      nebWash(px(300, 0.15), py(160, 0.15), 260, "rgba(232,213,168,0.22)");
      nebWash(px(980, 0.15), py(180, 0.15), 280, "rgba(250,240,210,0.20)");
      const bhX = px(640, 0.15);
      const bhY = py(240, 0.15);
      const ring = ctx.createRadialGradient(bhX, bhY, 55, bhX, bhY, 120);
      ring.addColorStop(0, "rgba(255,200,120,0.85)");
      ring.addColorStop(0.35, "rgba(255,150,60,0.35)");
      ring.addColorStop(1, "rgba(255,150,60,0)");
      ctx.fillStyle = ring;
      ctx.beginPath();
      ctx.arc(bhX, bhY, 120, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#050505";
      ctx.beginPath();
      ctx.arc(bhX, bhY, 58, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(255,220,160,0.7)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(bhX, bhY, 58, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    // (2) 緑の星雲＋サイケな結晶。
    if (nebGreen > 0.01) {
      ctx.save();
      ctx.globalAlpha = nebGreen;
      nebWash(px(640, 0.15), py(300, 0.15), 480, "rgba(34,197,94,0.26)");
      nebWash(px(300, 0.15), py(160, 0.15), 260, "rgba(74,222,128,0.22)");
      nebWash(px(980, 0.15), py(180, 0.15), 280, "rgba(16,185,129,0.20)");
      const crystal = (x: number, y: number, s: number, rot: number, c: string) => {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(rot);
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.moveTo(0, -s);
        ctx.lineTo(s * 0.55, 0);
        ctx.lineTo(0, s);
        ctx.lineTo(-s * 0.55, 0);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      };
      crystal(px(300, 0.15), py(200, 0.15), 70, t * 0.15, "rgba(34,211,238,0.35)");
      crystal(px(700, 0.15), py(140, 0.15), 90, -t * 0.1, "rgba(232,121,249,0.30)");
      crystal(px(980, 0.15), py(280, 0.15), 60, t * 0.2, "rgba(74,222,128,0.35)");
      crystal(px(520, 0.15), py(330, 0.15), 50, -t * 0.18, "rgba(250,204,21,0.28)");
      ctx.restore();
    }
    // (3) オレンジの炎＋青い雲 (雲が炎を部分的に覆う)。
    if (nebFire > 0.01) {
      ctx.save();
      ctx.globalAlpha = nebFire;
      nebWash(px(640, 0.15), py(300, 0.15), 480, "rgba(249,115,22,0.30)");
      nebWash(px(300, 0.15), py(160, 0.15), 260, "rgba(234,88,12,0.24)");
      nebWash(px(980, 0.15), py(180, 0.15), 280, "rgba(251,146,60,0.22)");
      const drift = Math.sin(t * 0.1) * 30;
      const cloud = (x: number, y: number, r: number, a: number) => {
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, `rgba(59,130,246,${a})`);
        g.addColorStop(1, "rgba(59,130,246,0)");
        ctx.fillStyle = g;
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
      };
      cloud(px(340, 0.15) + drift, py(200, 0.15), 240, 0.5);
      cloud(px(900, 0.15) - drift, py(260, 0.15), 280, 0.45);
      cloud(px(640, 0.15), py(120, 0.15), 200, 0.35);
      ctx.restore();
    }
    // (V-1706-16-R: 地球＋太陽のシーンは本家の終点にはないため削除。)
    for (let i = 0; i < 3; i++) {
      const bx = px(320 + i * 320, 0.2);
      const sway = Math.sin(t * 0.4 + i * 2.2) * 14;
      const g = ctx.createLinearGradient(bx + sway, -100, bx + sway, 720);
      g.addColorStop(0, "rgba(180,160,255,0.16)");
      g.addColorStop(1, "rgba(180,160,255,0)");
      ctx.save();
      ctx.fillStyle = g;
      ctx.fillRect(bx + sway - 26, -100, 52, 820);
      ctx.restore();
    }
    // グリッドの床: 消失点 (640, 560) から放射状に広がる線 + 横線。
    ctx.save();
    ctx.strokeStyle = "rgba(103,232,249,0.20)";
    ctx.lineWidth = 2;
    const vx = px(640, 0.6);
    const vy = py(560, 0.6);
    for (let i = -6; i <= 6; i++) {
      ctx.beginPath();
      ctx.moveTo(vx + i * 26, vy);
      ctx.lineTo(vx + i * 190, 760);
      ctx.stroke();
    }
    for (let j = 0; j < 5; j++) {
      const y = vy + 22 + j * j * 14;
      ctx.globalAlpha = 0.22 - j * 0.03;
      ctx.beginPath();
      ctx.moveTo(-500, y);
      ctx.lineTo(1800, y);
      ctx.stroke();
    }
    ctx.restore();
    // 漂う粒子 (ゆっくり上昇)。
    ctx.save();
    for (let i = 0; i < 24; i++) {
      const x = bgHash(i, 5) * 1500 - 110;
      const y = wrap(700 - ((t * 22 + i * 61) % 700), -40, 720);
      ctx.globalAlpha = 0.25 + 0.35 * bgHash(i, 9);
      ctx.fillStyle = "#c4b5fd";
      ctx.beginPath();
      ctx.arc(px(x, 0.35), y, 1.5 + bgHash(i, 13) * 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  } else if (stageId === "harbor") {
    // 夢の泉 (カービィ): 夕焼け空の下の緑の丘、中央の噴水、舞うきらめき。
    // 空は drawStage の夕焼けグラデーション (紫→桃→橙) のまま。
    // (旧: 夕暮れの波止場・海・帆船・灯台。harbor は夢の泉のため描き直し。)
    stars(40, 320, 0.8);
    // 緑の丘 (2層)。
    hills(600, 26, "rgba(52,120,62,0.85)", 0.2, 0);
    hills(640, 20, "rgba(34,92,48,0.95)", 0.45, 300);
    // 丘の上の木 (小さな丸い木を 3 本)。
    for (let i = 0; i < 3; i++) {
      const tx0 = px(180 + i * 460, 0.35);
      const ty0 = py(560 + (i % 2) * 20, 0.35);
      ctx.save();
      ctx.fillStyle = "rgba(96,64,32,0.95)";
      ctx.fillRect(tx0 - 3, ty0 - 34, 6, 34);
      ctx.fillStyle = "rgba(46,139,74,0.95)";
      ctx.beginPath();
      ctx.arc(tx0, ty0 - 46, 20, 0, Math.PI * 2);
      ctx.arc(tx0 - 14, ty0 - 36, 12, 0, Math.PI * 2);
      ctx.arc(tx0 + 14, ty0 - 36, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    // 中央の噴水 (石の台座＋水柱。夢の泉の象徴)。
    const fx = px(640, 0.5);
    const fy = py(620, 0.5);
    ctx.save();
    // 台座 (下の水盤＋柱＋上の水盤)。
    ctx.fillStyle = "rgba(168,164,178,0.95)";
    ctx.beginPath();
    ctx.ellipse(fx, fy, 74, 16, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(140,136,152,0.95)";
    ctx.fillRect(fx - 10, fy - 52, 20, 52);
    ctx.beginPath();
    ctx.ellipse(fx, fy - 52, 30, 8, 0, 0, Math.PI * 2);
    ctx.fill();
    // 水 (中央の水柱と左右の弧。放物線で上がって水盤に落ちる)。
    for (let k = 0; k < 5; k++) {
      const p = ((t * 0.9 + k * 0.2) % 1);
      const side = k === 0 ? 0 : k % 2 === 1 ? -1 : 1;
      const wx = fx + side * p * 52;
      const wy = fy - 52 - Math.sin(p * Math.PI) * 36 - (side === 0 ? p * 26 : 0);
      ctx.globalAlpha = 0.9 - p * 0.45;
      ctx.fillStyle = "#bfe6ff";
      ctx.beginPath();
      ctx.arc(wx, wy, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    // 水盤のきらめき。
    ctx.save();
    for (let i = 0; i < 8; i++) {
      const kx = fx - 60 + bgHash(i, 41) * 120;
      ctx.globalAlpha = 0.4 + 0.4 * Math.sin(t * 2 + i * 1.7);
      ctx.fillStyle = "#cfeeff";
      ctx.fillRect(kx, fy - 4, 8, 2);
    }
    ctx.restore();
    // 舞うきらめき (星の粉)。
    ctx.save();
    for (let i = 0; i < 12; i++) {
      const sx0 = wrap(bgHash(i, 43) * 1400 - 100 + t * (4 + (i % 3) * 3), -100, 1400);
      const sy0 = 120 + bgHash(i, 47) * 380 + Math.sin(t * 0.8 + i) * 8;
      ctx.globalAlpha = 0.35 + 0.35 * Math.sin(t * 2.2 + i * 1.9);
      ctx.fillStyle = "#ffe9a8";
      ctx.beginPath();
      ctx.arc(sx0, sy0, 1.6 + bgHash(i, 49) * 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    cloud(wrap(200 + t * 8, -260, 1560), 150, 1.2, 0.5);
    cloud(wrap(850 + t * 6, -260, 1560), 210, 1, 0.45);
    birds(3, 120, 9);
    // V-0906-7: 水面の反射・しぶき・柱 (本家 SmashWiki「Fountain of Dreams」)。
    // 水面 (画面下部の帯。夕焼けを映すグラデーション)。
    const waterY = py(660, 0.5);
    const wg = ctx.createLinearGradient(0, waterY, 0, 720);
    wg.addColorStop(0, "rgba(255,170,90,0.30)");
    wg.addColorStop(0.5, "rgba(160,108,213,0.28)");
    wg.addColorStop(1, "rgba(91,75,138,0.45)");
    ctx.fillStyle = wg;
    ctx.fillRect(-500, waterY, 2280, 60);
    // 反射の筋 (噴水・夕焼けの映り込みを横筋で表現。ゆらゆら揺れる)。
    for (let i = 0; i < 14; i++) {
      const rx = px(-100 + bgHash(i, 7) * 1480, 0.2);
      const ry = waterY + 6 + bgHash(i, 11) * 44;
      const rw = 30 + bgHash(i, 5) * 90;
      ctx.fillStyle = `rgba(255,255,255,${0.10 + 0.12 * bgHash(i, 3)})`;
      ctx.fillRect(rx, ry + Math.sin(t * 1.2 + i * 2.1) * 2, rw, 2);
    }
    // 噴水のしぶき (水盤の縁で弾ける水滴。上がって消える)。
    for (let i = 0; i < 12; i++) {
      const ph = (t * 1.6 + i * 0.35) % 1;
      const ang = bgHash(i, 17) * Math.PI * 2;
      const sr = 16 + ph * 70;
      const spX = fx + Math.cos(ang) * sr;
      const spY = fy - ph * 44 + Math.sin(ang) * sr * 0.3;
      ctx.fillStyle = `rgba(220,240,255,${0.9 * (1 - ph)})`;
      ctx.beginPath();
      ctx.arc(spX, spY, 2 + bgHash(i, 19) * 2, 0, Math.PI * 2);
      ctx.fill();
    }
    // 遠景の柱 (本家はステージ下に壁ジャンプ可能な柱がある。ここでは装飾のみで
    // 描く。判定を持つ柱はエンジン側の仕事のため未実装)。
    for (const pcx of [px(240, 0.2), px(1040, 0.2)]) {
      ctx.fillStyle = "rgba(90,95,105,0.85)";
      ctx.fillRect(pcx - 13, py(640, 0.2), 26, 80);
      ctx.fillStyle = "rgba(120,125,135,0.85)";
      ctx.fillRect(pcx - 19, py(632, 0.2), 38, 12);
    }

  } else if (stageId === "skyline") {
    // タウンアンドシティ (どうぶつの森): 夜の街並み。月・星、灯りのついた窓、
    // 街灯、広場の木。本家は昼→夕→夜と遷移するが、空は drawStage の夜の
    // グラデーションのため夜の街を描く (昼の街にするには空の色も変える必要があり、
    // 3D 側の STAGE_SKY_STOPS との同期が要るため別途)。
    // (旧: 夜の空中庭園・浮島・雲海。skyline はタウンアンドシティのため描き直し。)
    stars(60, 420, 0.9);
    // 月。
    const mx = px(1050, 0.15);
    const my = py(120, 0.15);
    const glow = ctx.createRadialGradient(mx, my, 0, mx, my, 150);
    glow.addColorStop(0, "rgba(220,230,255,0.5)");
    glow.addColorStop(1, "rgba(220,230,255,0)");
    ctx.save();
    ctx.fillStyle = glow;
    ctx.fillRect(-500, -400, STAGE_W + 1000, STAGE_H + 800);
    ctx.fillStyle = "#e8eefc";
    ctx.beginPath();
    ctx.arc(mx, my, 42, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(160,170,200,0.5)";
    ctx.beginPath();
    ctx.arc(mx - 12, my - 8, 8, 0, Math.PI * 2);
    ctx.arc(mx + 10, my + 12, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    // 遠景のビル群 (暗いシルエット)。
    ctx.save();
    ctx.fillStyle = "rgba(16,20,48,0.9)";
    for (let i = 0; i < 7; i++) {
      const bx = px(-40 + i * 210, 0.2);
      const bh = 130 + bgHash(i, 51) * 130;
      ctx.fillRect(bx, 640 - bh, 150, bh);
      // 屋上のアンテナ。
      if (i % 2 === 0) ctx.fillRect(bx + 70, 640 - bh - 26, 4, 26);
    }
    ctx.restore();
    // 近景の家並み (三角屋根＋灯りのついた窓)。
    for (let i = 0; i < 6; i++) {
      const bx = px(20 + i * 220, 0.45);
      const bw = 170;
      const bh = 110 + bgHash(i, 53) * 90;
      const by = 640;
      ctx.save();
      ctx.fillStyle = i % 2 === 0 ? "rgba(48,44,80,0.95)" : "rgba(40,52,84,0.95)";
      ctx.fillRect(bx, by - bh, bw, bh);
      // 三角屋根。
      ctx.beginPath();
      ctx.moveTo(bx - 8, by - bh);
      ctx.lineTo(bx + bw / 2, by - bh - 34);
      ctx.lineTo(bx + bw + 8, by - bh);
      ctx.closePath();
      ctx.fill();
      // 窓 (灯りがついたものと消えたもの)。
      for (let wy = 0; wy < 3; wy++) {
        for (let wx = 0; wx < 4; wx++) {
          const lit = bgHash(i * 12 + wy * 4 + wx, 57) > 0.35;
          ctx.fillStyle = lit ? `rgba(255,214,120,${0.75 + 0.25 * Math.sin(t * 2 + i + wy)})` : "rgba(20,24,52,0.9)";
          ctx.fillRect(bx + 18 + wx * 38, by - bh + 22 + wy * 30, 16, 20);
        }
      }
      ctx.restore();
    }
    // 街灯 (暖かい光)。
    for (let i = 0; i < 4; i++) {
      const lx = px(150 + i * 330, 0.5);
      ctx.save();
      ctx.fillStyle = "rgba(30,28,48,0.95)";
      ctx.fillRect(lx - 2, 560, 4, 80);
      ctx.fillStyle = `rgba(255,220,140,${0.85 + 0.15 * Math.sin(t * 3 + i)})`;
      ctx.beginPath();
      ctx.arc(lx, 556, 7, 0, Math.PI * 2);
      ctx.fill();
      const lg = ctx.createRadialGradient(lx, 556, 0, lx, 556, 46);
      lg.addColorStop(0, "rgba(255,220,140,0.35)");
      lg.addColorStop(1, "rgba(255,220,140,0)");
      ctx.fillStyle = lg;
      ctx.beginPath();
      ctx.arc(lx, 556, 46, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    // 広場の木。
    const tx = px(640, 0.5);
    ctx.save();
    ctx.fillStyle = "rgba(40,28,20,0.95)";
    ctx.fillRect(tx - 4, 580, 8, 60);
    ctx.fillStyle = "rgba(34,90,52,0.95)";
    ctx.beginPath();
    ctx.arc(tx, 566, 26, 0, Math.PI * 2);
    ctx.arc(tx - 18, 578, 16, 0, Math.PI * 2);
    ctx.arc(tx + 18, 578, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    cloud(wrap(300 + t * 7, -260, 1560), 480, 1.2, 0.25);
    cloud(wrap(950 + t * 5, -260, 1560), 540, 1, 0.2);
    birds(3, 90, 9);

  } else if (stageId === "forge") {
    // 溶鉱炉: 溶岩の光、煙突のシルエット、舞い上がる火の粉。
    const gx = px(640, 0.3);
    const glow = ctx.createRadialGradient(gx, 760, 0, gx, 760, 560);
    glow.addColorStop(0, `rgba(255,120,30,${0.42 + 0.12 * Math.sin(t * 0.8)})`);
    glow.addColorStop(0.6, "rgba(255,80,20,0.18)");
    glow.addColorStop(1, "rgba(255,80,20,0)");
    ctx.save();
    ctx.fillStyle = glow;
    ctx.fillRect(-500, -400, STAGE_W + 1000, STAGE_H + 800);
    ctx.restore();
    // 煙突 (光るスリット付き)。
    ctx.save();
    for (let i = 0; i < 3; i++) {
      const bx = px(150 + i * 480, 0.35);
      const bh = 200 + (i % 2) * 70;
      ctx.fillStyle = "rgba(14,8,8,0.92)";
      ctx.fillRect(bx, 640 - bh, 64, bh + 80);
      ctx.fillRect(bx - 8, 640 - bh - 16, 80, 16);
      ctx.fillStyle = "rgba(255,140,40,0.85)";
      ctx.fillRect(bx + 22, 640 - bh + 30, 20, 8);
      ctx.fillRect(bx + 22, 640 - bh + 60, 20, 8);
    }
    ctx.restore();
    // 火の粉 (上昇して消える)。
    ctx.save();
    for (let i = 0; i < 26; i++) {
      const x = bgHash(i, 31) * 1500 - 110;
      const y = wrap(700 - ((t * (40 + (i % 4) * 14) + i * 83) % 700), -40, 720);
      const flick = 0.4 + 0.6 * Math.abs(Math.sin(t * 5 + i));
      ctx.globalAlpha = flick * (0.35 + 0.45 * bgHash(i, 33));
      ctx.fillStyle = i % 3 === 0 ? "#ffd60a" : "#ff7b24";
      ctx.beginPath();
      ctx.arc(px(x, 0.5), y, 1.5 + bgHash(i, 35) * 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    // 溶岩の池 (下部。泡が膨らんではじける)。
    ctx.save();
    ctx.fillStyle = "rgba(200,60,10,0.85)";
    ctx.fillRect(-500, 668, STAGE_W + 1000, 160);
    ctx.fillStyle = "rgba(255,150,40,0.9)";
    ctx.fillRect(-500, 668, STAGE_W + 1000, 5);
    // 溶岩の泡 (決まった周期で膨らみ、弾けて消える)。
    for (let i = 0; i < 10; i++) {
      const bx0 = px(bgHash(i, 91) * 1300 - 10, 0.5);
      const by0 = 736 + bgHash(i, 95) * 30;
      const period = 1.6 + bgHash(i, 93) * 1.2;
      const ph = ((t + i * 0.7) % period) / period; // 0→1
      const br = 4 + ph * ph * 16;
      const ba = ph < 0.85 ? 0.85 : ((1 - ph) / 0.15) * 0.85;
      ctx.globalAlpha = ba;
      ctx.fillStyle = i % 2 === 0 ? "#ffb13d" : "#ff7b24";
      ctx.beginPath();
      ctx.arc(bx0, by0, br, 0, Math.PI * 2);
      ctx.fill();
      // 弾けた後の飛沫。
      if (ph >= 0.85) {
        ctx.globalAlpha = ((1 - ph) / 0.15) * 0.7;
        ctx.fillStyle = "#ffd60a";
        ctx.beginPath();
        ctx.arc(bx0 - 8, by0 - 10, 2, 0, Math.PI * 2);
        ctx.arc(bx0 + 8, by0 - 10, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // 地面の亀裂 (溶岩の光が脈打つ)。
    ctx.globalAlpha = 0.35 + 0.25 * Math.sin(t * 1.6);
    ctx.strokeStyle = "#ff8c2e";
    ctx.lineWidth = 2;
    for (let i = 0; i < 3; i++) {
      const cx0 = 260 + i * 380;
      ctx.beginPath();
      ctx.moveTo(cx0, 730);
      ctx.lineTo(cx0 + 18, 746);
      ctx.lineTo(cx0 + 6, 762);
      ctx.lineTo(cx0 + 24, 778);
      ctx.stroke();
    }
    ctx.restore();
    // ブリンスタの酸 (196Z3 6-10 P2。エンジンの updateAcid と連動)。
    // 上昇中のみ水面 (acidY) から下を酸で覆う。平常時は溶岩の池 (y668) のみ。
    // 3D 背景用にもここに描く (2D は drawStage の末尾でも足場の上に重ねる)。
    if (acidY != null && acidY < 668) {
      ctx.save();
      ctx.fillStyle = "rgba(220,70,10,0.92)";
      ctx.fillRect(-500, acidY, STAGE_W + 1000, 828 - acidY);
      ctx.fillStyle = "rgba(255,160,50,0.95)";
      ctx.fillRect(-500, acidY, STAGE_W + 1000, 5);
      // 酸の泡 (水面近くで膨らんではじける)。
      for (let i = 0; i < 8; i++) {
        const bx0 = px(bgHash(i, 97) * 1300 - 10, 0.5);
        const period = 1.4 + bgHash(i, 99) * 1.0;
        const ph = ((t + i * 0.9) % period) / period;
        const br = 3 + ph * ph * 12;
        ctx.globalAlpha = ph < 0.85 ? 0.9 : ((1 - ph) / 0.15) * 0.9;
        ctx.fillStyle = i % 2 === 0 ? "#ffb13d" : "#ff7b24";
        ctx.beginPath();
        ctx.arc(bx0, acidY + 14 + bgHash(i, 101) * 30, br, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  } else if (stageId === "village") {
    // すま村 (スマッシュビレッジ/どうぶつの森): 夕方の村を上から見下ろす構図。
    // 出典: SmashWiki「Smashville」/ Nookipedia — 村の家並み・川と橋・役場・博物館・
    // 仕立て屋 (エイブルシスターズ)・大きな木・花・風船。夕方なので窓は明かりがつく。
    // V-1706-14: 時間帯で空・太陽/月・星・住民が変わる (本家は内部時計)。
    const band = villageTimeBand();
    // --- 太陽 / 月 (遠景。夜は月) ---
    if (band === "night") {
      ctx.save();
      ctx.fillStyle = "rgba(220,225,255,0.9)";
      ctx.beginPath(); ctx.arc(px(1050, 0.15), py(180, 0.15), 34, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "rgba(180,190,220,0.9)";
      ctx.beginPath(); ctx.arc(px(1040, 0.15), py(172, 0.15), 7, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(px(1062, 0.15), py(190, 0.15), 5, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    } else {
      const sunY = band === "day" ? 200 : band === "dawn" ? 420 : 560;
      ctx.save();
      ctx.fillStyle = "rgba(255,190,90,0.25)";
      ctx.beginPath(); ctx.arc(px(1050, 0.15), py(sunY, 0.15), 150, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = band === "dawn" ? "rgba(255,170,110,0.9)" : "rgba(255,222,140,0.9)";
      ctx.beginPath(); ctx.arc(px(1050, 0.15), py(sunY, 0.15), 44, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
    // --- 星 (夜に強く、夕方に少し。昼はほとんど見えない) ---
    stars(26, 220, band === "night" ? 1 : band === "dusk" ? 0.8 : band === "dawn" ? 0.4 : 0.12);
    // --- 雲 (夕方・夜明けはピンク、昼は白、夜はなし) ---
    const duskCloud = (x: number, y: number, s: number, alpha: number) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = band === "day" ? "#ffffff" : "#f7c9d9";
      ctx.beginPath();
      ctx.ellipse(x, y, 52 * s, 18 * s, 0, 0, Math.PI * 2);
      ctx.ellipse(x - 30 * s, y + 6 * s, 34 * s, 13 * s, 0, 0, Math.PI * 2);
      ctx.ellipse(x + 32 * s, y + 5 * s, 36 * s, 14 * s, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };
    if (band !== "night") {
      duskCloud(wrap(180 + t * 10, -260, 1560), 120, 1.2, 0.8);
      duskCloud(wrap(750 + t * 8, -260, 1560), 80, 0.9, 0.75);
      duskCloud(wrap(1180 + t * 12, -260, 1560), 170, 1, 0.7);
    }
    // --- 遠くの丘 (2層) ---
    hills(600, 26, "rgba(74,63,110,0.85)", 0.25, 0);
    hills(622, 16, "rgba(52,80,66,0.9)", 0.3, 300);
    // --- 村の地面 (草の帯) ---
    ctx.save();
    ctx.fillStyle = "#5d8f4a";
    ctx.fillRect(px(-400, 0.4), py(600, 0.4), 2200, 170);
    ctx.fillStyle = "#6fa854";
    ctx.fillRect(px(-400, 0.4), py(600, 0.4), 2200, 7);
    ctx.restore();
    // --- 川 (村を斜めに流れる) ---
    ctx.save();
    ctx.strokeStyle = "#5fa8d8"; ctx.lineWidth = 26; ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(px(-120, 0.4), py(648, 0.4));
    ctx.quadraticCurveTo(px(420, 0.4), py(618, 0.4), px(760, 0.4), py(664, 0.4));
    ctx.quadraticCurveTo(px(1120, 0.4), py(700, 0.4), px(1560, 0.4), py(662, 0.4));
    ctx.stroke();
    ctx.strokeStyle = "rgba(190,225,245,0.7)"; ctx.lineWidth = 8;
    ctx.stroke();
    ctx.restore();
    // --- 橋 (アーチ型の木の橋。City Folk 風) ---
    const bridge = (bx: number, by: number) => {
      const x0 = px(bx, 0.4);
      const y0 = py(by, 0.4);
      ctx.save();
      ctx.strokeStyle = "#b98a4e"; ctx.lineWidth = 9; ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x0 - 48, y0 + 4);
      ctx.quadraticCurveTo(x0, y0 - 22, x0 + 48, y0 + 4);
      ctx.stroke();
      ctx.strokeStyle = "#8a5f30"; ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x0 - 48, y0 - 8);
      ctx.quadraticCurveTo(x0, y0 - 34, x0 + 48, y0 - 8);
      ctx.stroke();
      for (const dx of [-40, -14, 14, 40]) {
        ctx.beginPath();
        ctx.moveTo(x0 + dx, y0 - 6);
        ctx.lineTo(x0 + dx, y0 - 20);
        ctx.stroke();
      }
      ctx.restore();
    };
    bridge(430, 636);
    bridge(1050, 676);
    // --- 木々 (家の後ろ。1本は大きな木) ---
    const tree = (bx: number, big?: boolean) => {
      const tx = px(bx, 0.5);
      const ty = py(600, 0.5);
      const r = big ? 46 : 26;
      ctx.fillStyle = "rgba(74,48,32,0.95)";
      ctx.fillRect(tx - (big ? 7 : 4), ty - (big ? 66 : 44), big ? 14 : 8, big ? 66 : 44);
      ctx.fillStyle = "rgba(38,122,62,0.95)";
      ctx.beginPath();
      ctx.arc(tx, ty - (big ? 78 : 56), r, 0, Math.PI * 2);
      ctx.arc(tx - r * 0.7, ty - (big ? 62 : 44), r * 0.7, 0, Math.PI * 2);
      ctx.arc(tx + r * 0.7, ty - (big ? 62 : 44), r * 0.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(86,168,90,0.7)";
      ctx.beginPath();
      ctx.arc(tx - r * 0.3, ty - (big ? 88 : 64), r * 0.5, 0, Math.PI * 2);
      ctx.fill();
    };
    tree(200, true);
    tree(420); tree(700); tree(900); tree(1100); tree(1300);
    // --- 村の家 (壁＋三角屋根＋ドア＋灯りのついた窓)。屋根色で見分ける。 ---
    const house = (bx: number, w: number, wall: string, roof: string, opts?: { door?: string; awning?: boolean; clock?: boolean; dome?: boolean; smoke?: boolean }) => {
      const by = py(600, 0.4);
      const hx = px(bx, 0.4);
      ctx.fillStyle = wall;
      ctx.fillRect(hx, by - 46, w, 46);
      ctx.fillStyle = roof;
      if (opts?.dome) {
        ctx.beginPath();
        ctx.arc(hx + w / 2, by - 46, w / 2, Math.PI, 0);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(hx - 10, by - 46);
        ctx.lineTo(hx + w / 2, by - 94);
        ctx.lineTo(hx + w + 10, by - 46);
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = opts?.door ?? "rgba(90,60,40,0.95)";
      ctx.fillRect(hx + w / 2 - 9, by - 26, 18, 26);
      // 窓 (夕方・夜は明かりがついている。昼はガラス)。
      ctx.fillStyle = band === "day" ? "#9fc8e8" : "#ffd76a";
      ctx.fillRect(hx + 12, by - 36, 14, 14);
      ctx.fillRect(hx + w - 26, by - 36, 14, 14);
      // ひさし (仕立て屋)。
      if (opts?.awning) {
        for (let s = 0; s < 5; s++) {
          ctx.fillStyle = s % 2 === 0 ? "#e85d75" : "#fff5f5";
          ctx.fillRect(hx + w / 2 - 26 + s * 11, by - 40, 11, 9);
        }
      }
      // 時計 (役場)。V-2606-NEW5: 本家すま村と同じく本体時計の実際の時刻を示す
      // (SmashWiki「Smashville」: 役場の時計は本体時計の実際の時刻を示す)。
      // 12時方向を基準に時計回り: 分針 = (分 + 秒/60)×6°、時針 = ((時%12) + 分/60)×30°。
      // 長さは従来の見た目に合わせる (分針 8・時針 約6.7)。
      if (opts?.clock) {
        ctx.fillStyle = "#fff8e8";
        ctx.beginPath(); ctx.arc(hx + w / 2, by - 62, 11, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = "#3a2a1a"; ctx.lineWidth = 2;
        const now = new Date();
        const cx = hx + w / 2, cy = by - 62;
        const minRad = ((now.getMinutes() + now.getSeconds() / 60) * 6) * Math.PI / 180;
        const hourRad = (((now.getHours() % 12) + now.getMinutes() / 60) * 30) * Math.PI / 180;
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + 8 * Math.sin(minRad), cy - 8 * Math.cos(minRad)); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + 6.7 * Math.sin(hourRad), cy - 6.7 * Math.cos(hourRad)); ctx.stroke();
      }
      // 煙突と煙。
      if (opts?.smoke) {
        ctx.fillStyle = "rgba(90,60,40,0.9)";
        ctx.fillRect(hx + w - 34, by - 76, 12, 32);
        ctx.fillStyle = "rgba(255,255,255,0.35)";
        for (let k = 0; k < 3; k++) {
          const sy = by - 84 - ((t * 12 + k * 14) % 42);
          ctx.beginPath(); ctx.arc(hx + w - 28 + Math.sin(t + k) * 4, sy, 5 + k * 2, 0, Math.PI * 2); ctx.fill();
        }
      }
    };
    house(60, 170, "#f2e3c2", "#7a4a3a", { clock: true, smoke: true }); // 役場 (前左・大きい)
    house(270, 130, "#f5eeda", "#c9a86a", { smoke: true }); // 住民の家 (ベージュ)
    house(440, 130, "#efe6f2", "#8a6ac0"); // 住民の家 (紫)
    house(610, 140, "#f5eeda", "#4e9a51"); // プレイヤーの家 (緑屋根・中央)
    house(790, 130, "#e6f2f2", "#3fa8a0", { door: "#a03a5a" }); // 住民の家 (水色・赤紫ドア)
    house(960, 150, "#f7d9e0", "#c65d7a", { awning: true }); // 仕立て屋 (エイブルシスターズ)
    house(1150, 120, "#e8e0d0", "#6a7a8a", { dome: true }); // 博物館 (ドーム屋根)
    // --- 花 ---
    for (let i = 0; i < 24; i++) {
      const fx = px(bgHash(i, 71) * 1500 - 110, 0.5);
      const fy = py(612 + bgHash(i, 73) * 70, 0.5);
      ctx.fillStyle = i % 3 === 0 ? "#ff8fb0" : i % 3 === 1 ? "#ffd76a" : "#ffffff";
      ctx.fillRect(fx, fy, 4, 4);
    }
    // --- 住民 (小さなシルエット) ---
    const villager = (bx: number, color: string, ear: boolean) => {
      const vx = px(bx, 0.5);
      const vy = py(600, 0.5);
      ctx.fillStyle = color;
      ctx.fillRect(vx - 8, vy - 22, 16, 22);
      ctx.beginPath(); ctx.arc(vx, vy - 30, 11, 0, Math.PI * 2); ctx.fill();
      if (ear) {
        ctx.beginPath();
        ctx.moveTo(vx - 10, vy - 36); ctx.lineTo(vx - 14, vy - 48); ctx.lineTo(vx - 4, vy - 40); ctx.closePath();
        ctx.moveTo(vx + 10, vy - 36); ctx.lineTo(vx + 14, vy - 48); ctx.lineTo(vx + 4, vy - 40); ctx.closePath();
        ctx.fill();
      }
    };
    villager(340, "#f2c94c", true);
    villager(920, "#7ec8e3", false);
    // V-1706-14: 背景キャラの種類追加 (本家は 25 通りの配置。時間帯ごとに変わる)。
    // しずえ (ピンク。夜以外に役場の前にいる)、たぬきち (茶。昼に店の前)、
    // セレステ (白いフクロウ。夜に博物館の前にいる)、フータ (昼は大きな木で昼寝)。
    if (band !== "night") villager(150, "#f2a0b5", false); // しずえ
    if (band === "day") villager(560, "#8a6a4a", false); // たぬきち
    if (band === "night") villager(1150, "#f5f0ff", false); // セレステ
    if (band === "day") {
      // フータの昼寝 (大きな木の枝で丸くなって寝る。Z が漂う)。
      ctx.save();
      ctx.fillStyle = "rgba(150,110,80,0.95)";
      ctx.beginPath();
      ctx.arc(px(200, 0.5), py(520, 0.5), 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 12px system-ui, sans-serif";
      ctx.fillText("Z", px(216, 0.5), py(508, 0.5) - ((t * 8) % 14));
      ctx.restore();
    }
    // --- 風船 (どうぶつの森の名物。ゆっくり漂う) ---
    const balX = wrap(240 + t * 14, -120, 1500);
    const balY = 150 + Math.sin(t * 0.5) * 12;
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,0.6)"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(balX, balY + 16); ctx.lineTo(balX + 6, balY + 52); ctx.stroke();
    ctx.fillStyle = "#e84a5f";
    ctx.beginPath(); ctx.arc(balX, balY, 16, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.beginPath(); ctx.arc(balX - 5, balY - 5, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#b98a4e";
    ctx.fillRect(balX + 1, balY + 52, 10, 10);
    ctx.restore();
    birds(2, 100, 11);
    // K.K. (とたけけ。家並みの間でギターを弾く犬。土曜の夜のすま村の名物)。
    // V-1706-14: 土曜 19:30 設営・20:00-24:00 コンサートのときだけ出る (本家通り)。
    const kk = villageKK();
    if (kk !== "none") {
    ctx.save();
    const kkX = px(770, 0.5);
    const kkY = py(600, 0.5);
    // スツール。
    ctx.fillStyle = "rgba(120,80,50,0.95)";
    ctx.fillRect(kkX - 10, kkY - 18, 20, 6);
    ctx.fillRect(kkX - 8, kkY - 12, 4, 12);
    ctx.fillRect(kkX + 4, kkY - 12, 4, 12);
    // 体と頭 (白い犬)。
    ctx.fillStyle = "#f5f0e8";
    ctx.fillRect(kkX - 9, kkY - 44, 18, 26);
    ctx.beginPath();
    ctx.arc(kkX, kkY - 52, 12, 0, Math.PI * 2);
    ctx.fill();
    // 耳 (垂れ耳)。
    ctx.fillStyle = "#3a3230";
    ctx.beginPath();
    ctx.ellipse(kkX - 12, kkY - 50, 4, 9, 0.3, 0, Math.PI * 2);
    ctx.ellipse(kkX + 12, kkY - 50, 4, 9, -0.3, 0, Math.PI * 2);
    ctx.fill();
    // サングラス。
    ctx.fillStyle = "#1a1a1a";
    ctx.fillRect(kkX - 9, kkY - 56, 18, 5);
    // ギター (弾く動きで少し揺れる)。
    ctx.save();
    ctx.translate(kkX + 4, kkY - 34);
    ctx.rotate(-0.5 + Math.sin(t * 2) * 0.05);
    ctx.fillStyle = "#c98a4e";
    ctx.beginPath();
    ctx.arc(0, 0, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(6, -2, 22, 4);
    ctx.restore();
    // 音符 (コンサート中だけゆっくり上に漂う。設営中はまだ鳴らない)。
    if (kk === "live") {
      ctx.fillStyle = "rgba(255,220,120,0.9)";
      ctx.font = "16px system-ui, sans-serif";
      for (let n = 0; n < 3; n++) {
        const ny = kkY - 78 - ((t * 10 + n * 22) % 66);
        const nx = kkX + 16 + Math.sin(t + n * 2) * 6;
        ctx.globalAlpha = 0.9 - ((kkY - 78 - ny) / 66) * 0.6;
        ctx.fillText(n % 2 === 0 ? "♪" : "♫", nx, ny);
      }
    }
    ctx.restore();
    } // K.K. ここまで
    // ホタル (夕方の村に漂う光。夕方と夜だけ)。
    if (band === "dusk" || band === "night") {
    ctx.save();
    for (let i = 0; i < 12; i++) {
      const hx0 = px(bgHash(i, 111) * 1300 - 10, 0.5);
      const hy0 = py(480 + bgHash(i, 113) * 110, 0.5) + Math.sin(t * 0.8 + i) * 8;
      ctx.globalAlpha = 0.3 + 0.6 * Math.abs(Math.sin(t * 1.5 + i * 1.7));
      ctx.fillStyle = "#d8f7a0";
      ctx.beginPath();
      ctx.arc(hx0, hy0, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    }
  } else if (stageId === "stadium") {
    // ポケモンスタジアム: 夜の照明、観客席の明かり、大きなスクリーン。
    // サーチライト (4本の光の柱)。
    for (let i = 0; i < 4; i++) {
      const bx = px(140 + i * 340, 0.2);
      const sway = Math.sin(t * 0.5 + i * 1.8) * 40;
      const g = ctx.createLinearGradient(bx, -100, bx + sway, 720);
      g.addColorStop(0, "rgba(255,255,220,0.14)");
      g.addColorStop(1, "rgba(255,255,220,0)");
      ctx.save();
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(bx - 24, -100);
      ctx.lineTo(bx + 24, -100);
      ctx.lineTo(bx + sway + 90, 720);
      ctx.lineTo(bx + sway - 90, 720);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    // 観客席の段 (2層のアーチ状のスタンド)。
    ctx.save();
    for (let tier = 0; tier < 2; tier++) {
      const ty = 560 + tier * 44;
      ctx.fillStyle = tier === 0 ? "rgba(28,34,64,0.9)" : "rgba(20,26,52,0.9)";
      ctx.beginPath();
      ctx.moveTo(-100, ty + 40);
      ctx.quadraticCurveTo(640, ty - 26, 1380, ty + 40);
      ctx.lineTo(1380, ty + 40 + 26);
      ctx.lineTo(-100, ty + 40 + 26);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "rgba(120,140,200,0.5)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-100, ty + 40);
      ctx.quadraticCurveTo(640, ty - 26, 1380, ty + 40);
      ctx.stroke();
    }
    ctx.restore();
    // 照明塔 (左右。ランプが順番に点滅する)。
    for (const side of [0, 1]) {
      const tx = px(side === 0 ? 60 : 1220, 0.3);
      ctx.save();
      ctx.fillStyle = "rgba(12,14,30,0.95)";
      ctx.fillRect(tx - 6, 300, 12, 300);
      ctx.fillRect(tx - 34, 288, 68, 16);
      for (let l = 0; l < 4; l++) {
        const on = Math.floor(t * 2 + l + side * 2) % 4 === 0;
        ctx.fillStyle = on ? "#fff8d0" : "rgba(120,120,140,0.8)";
        ctx.beginPath();
        ctx.arc(tx - 24 + l * 16, 296, 5, 0, Math.PI * 2);
        ctx.fill();
        if (on) {
          ctx.fillStyle = "rgba(255,248,208,0.25)";
          ctx.beginPath();
          ctx.arc(tx - 24 + l * 16, 296, 12, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }
    // V-1706-15: ステージ下の夜空と大都市 (本家: ステージの下の地面が見え、
    // ポケモンスタジアム2を囲む巨大な大都市と夜空・星が見える)。最下部に
    // ビルのシルエットと明かりの窓を描く (観客席の下の帯)。
    ctx.save();
    for (let i = 0; i < 14; i++) {
      const bx0 = -40 + i * 96 + bgHash(i, 201) * 30;
      const bh = 16 + bgHash(i, 203) * 24;
      ctx.fillStyle = "rgba(10,14,34,0.95)";
      ctx.fillRect(bx0, 720 - bh, 70, bh);
      ctx.fillStyle = "rgba(255,220,120,0.85)";
      for (let w = 0; w < 4; w++) {
        if (bgHash(i * 7 + w, 207) > 0.4) {
          ctx.fillRect(bx0 + 8 + w * 15, 720 - bh + 6 + bgHash(i + w, 211) * (bh - 12), 6, 7);
        }
      }
    }
    ctx.restore();
    // 観客のカメラフラッシュ (決まったタイミングで白く光る)。
    ctx.save();
    for (let i = 0; i < 10; i++) {
      const ph = (t * 0.5 + i * 0.37) % 5;
      if (ph < 0.18) {
        const fx0 = px(bgHash(i, 121) * 1300 - 10, 0.55);
        const fy0 = 606 + bgHash(i, 123) * 80;
        ctx.globalAlpha = 1 - ph / 0.18;
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(fx0, fy0, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
    // 大きなスクリーン (色がゆっくり変わる)。
    ctx.save();
    const sx = px(640, 0.3);
    const sy = py(180, 0.3);
    const hue = (Math.sin(t * 0.2) * 0.5 + 0.5) * 60 + 200;
    ctx.fillStyle = "rgba(10,12,30,0.9)";
    ctx.fillRect(sx - 130, sy - 70, 260, 140);
    ctx.fillStyle = `hsla(${hue}, 80%, 60%, 0.85)`;
    ctx.fillRect(sx - 118, sy - 58, 236, 116);
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.font = "900 34px system-ui, sans-serif";
    ctx.textAlign = "center";
    // V-1706-15: 変形 5 秒前の予告 (本家: ジャンボトロンが次の変形のシンボルで
    // 予告する。電気＝稲妻、氷＝雪の結晶、地面＝山、飛行＝雲、基本形＝モンスターボール)。
    // 変形が無効 (Ω/戦場化) のときは予告しない。
    const nextTr = info?.transformDisabled ? null : (info?.fightTime != null ? nextTransformInfo(stageId, info.fightTime) : null);
    const warnTr = nextTr && nextTr.inSec <= 5 ? nextTr : null;
    // 変形中はフォーム名を表示する (196Z3 6-7 P1)。基本形では 8秒ごとに
    // 「VS」とモンスターボールを切り替える。予告中はシンボル＋残り秒数を出す。
    if (warnTr) {
      drawTransformSymbol(ctx, sx, sy - 8, warnTr.formId, 30);
      ctx.font = "900 20px system-ui, sans-serif";
      ctx.fillText(`あと ${Math.ceil(warnTr.inSec)}秒`, sx, sy + 46);
    } else if (form === "ground" || form === "ice" || form === "electric" || form === "flying") {
      ctx.fillText(form === "ground" ? "GROUND" : form === "ice" ? "ICE" : form === "electric" ? "ELECTRIC" : "FLYING", sx, sy + 12);
    } else if (Math.floor(t / 8) % 2 === 0) {
      ctx.fillText("VS", sx, sy + 12);
    } else {
      ctx.save();
      ctx.beginPath();
      ctx.arc(sx, sy, 34, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = "#e8443a";
      ctx.fillRect(sx - 34, sy - 34, 68, 34);
      ctx.fillStyle = "#f5f5f5";
      ctx.fillRect(sx - 34, sy, 68, 34);
      ctx.fillStyle = "#22222e";
      ctx.fillRect(sx - 34, sy - 4, 68, 8);
      ctx.beginPath();
      ctx.arc(sx, sy, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#f5f5f5";
      ctx.beginPath();
      ctx.arc(sx, sy, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    // V-1706-15: 順位と残り時間 (本家: ジャンボトロンは順位と残り時間も表示する)。
    if (!warnTr && info?.ranks && info?.timeLeft != null) {
      ctx.font = "900 16px system-ui, sans-serif";
      const tl = info.timeLeft;
      const mm = Math.floor(tl / 60);
      const ss = String(Math.floor(tl % 60)).padStart(2, "0");
      ctx.fillText(`1位 P${info.ranks[0] === 1 ? 1 : 2} ・ 残り ${mm}:${ss}`, sx, sy + 52);
    }
    ctx.restore();
    // ポケモンスタジアム2の変形背景 (196Z3 6-7 P1。本家: 変形ごとに背景が変わる。
    // ゲストポケモンは本家で各フォームに現れる 8 体のうち 2〜3 体を簡略シルエットで描く)。
    if (form === "ground") {
      // 土の山 (左。主足場の左端から盛り上がる) と小屋 (右。化石のある小屋)。
      ctx.save();
      ctx.fillStyle = "rgba(122,84,48,0.95)";
      ctx.beginPath();
      ctx.moveTo(px(120, 0.4), 560);
      ctx.quadraticCurveTo(px(220, 0.4), 458, px(330, 0.4), 468);
      ctx.quadraticCurveTo(px(420, 0.4), 480, px(470, 0.4), 560);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "rgba(96,168,84,0.95)";
      ctx.beginPath();
      ctx.ellipse(px(280, 0.4), 466, 70, 12, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(90,60,40,0.95)";
      ctx.fillRect(px(880, 0.4), 480, 120, 80);
      ctx.fillStyle = "rgba(140,90,60,0.95)";
      ctx.beginPath();
      ctx.moveTo(px(870, 0.4), 482);
      ctx.lineTo(px(940, 0.4), 440);
      ctx.lineTo(px(1010, 0.4), 482);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "rgba(255,220,120,0.9)";
      ctx.fillRect(px(920, 0.4), 510, 24, 30);
      // カラカラ (土の山の上。頭蓋骨をかぶった小さな体)。
      ctx.fillStyle = "rgba(190,160,110,0.95)";
      ctx.beginPath();
      ctx.arc(px(300, 0.4), 448, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(240,235,220,0.95)";
      ctx.beginPath();
      ctx.arc(px(300, 0.4), 441, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#22222e";
      ctx.beginPath();
      ctx.arc(px(296, 0.4), 440, 2, 0, Math.PI * 2);
      ctx.arc(px(304, 0.4), 440, 2, 0, Math.PI * 2);
      ctx.fill();
      // ダグトリオ (右。地面から出た 3 つの頭)。
      for (let d = 0; d < 3; d++) {
        const dTop = 528 - (d === 1 ? 12 : 0);
        ctx.fillStyle = "rgba(150,100,60,0.95)";
        ctx.beginPath();
        ctx.arc(px(1020 + d * 26, 0.4), dTop, 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#22222e";
        ctx.beginPath();
        ctx.arc(px(1016 + d * 26, 0.4), dTop - 2, 2, 0, Math.PI * 2);
        ctx.arc(px(1024 + d * 26, 0.4), dTop - 2, 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "rgba(230,120,120,0.9)";
        ctx.beginPath();
        ctx.arc(px(1020 + d * 26, 0.4), dTop + 6, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    } else if (form === "ice") {
      // 雪の小屋 (屋根に雪) と主足場の雪・つらら。
      ctx.save();
      ctx.fillStyle = "rgba(90,60,40,0.95)";
      ctx.fillRect(px(880, 0.4), 480, 120, 80);
      ctx.fillStyle = "rgba(140,90,60,0.95)";
      ctx.beginPath();
      ctx.moveTo(px(870, 0.4), 482);
      ctx.lineTo(px(940, 0.4), 440);
      ctx.lineTo(px(1010, 0.4), 482);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "rgba(245,250,255,0.95)";
      ctx.beginPath();
      ctx.moveTo(px(872, 0.4), 480);
      ctx.lineTo(px(940, 0.4), 442);
      ctx.lineTo(px(1008, 0.4), 480);
      ctx.lineTo(px(990, 0.4), 486);
      ctx.lineTo(px(940, 0.4), 462);
      ctx.lineTo(px(890, 0.4), 486);
      ctx.closePath();
      ctx.fill();
      // V-2201-NEW6: 小屋の壁の猫ポスター (本家 SmashWiki「Pokémon Stadium 2」の
      // トリビア: 氷形態の小屋の壁に子猫のポスターがある)。
      ctx.fillStyle = "rgba(250,245,230,0.95)";
      ctx.fillRect(px(918, 0.4), 500, 26, 32);
      ctx.strokeStyle = "rgba(120,90,60,0.9)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(px(918, 0.4), 500, 26, 32);
      // 子猫の顔 (耳＋丸い顔＋目)。
      const catX = px(931, 0.4);
      const catY = 516;
      ctx.fillStyle = "rgba(230,180,120,0.95)";
      ctx.beginPath();
      ctx.moveTo(catX - 7, catY - 4);
      ctx.lineTo(catX - 5, catY - 10);
      ctx.lineTo(catX - 1, catY - 5);
      ctx.closePath();
      ctx.moveTo(catX + 7, catY - 4);
      ctx.lineTo(catX + 5, catY - 10);
      ctx.lineTo(catX + 1, catY - 5);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.arc(catX, catY, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#22222e";
      ctx.beginPath();
      ctx.arc(catX - 3, catY - 1, 1.2, 0, Math.PI * 2);
      ctx.arc(catX + 3, catY - 1, 1.2, 0, Math.PI * 2);
      ctx.fill();
      // 主足場の上の雪。
      ctx.fillStyle = "rgba(245,250,255,0.9)";
      ctx.fillRect(px(136, 0.4), 548, 1008, 12);
      // 横足場の下のつらら。
      ctx.fillStyle = "rgba(200,230,255,0.9)";
      for (let ic = 0; ic < 6; ic++) {
        const ix = px(360 + ic * 26, 0.4);
        ctx.beginPath();
        ctx.moveTo(ix - 5, 432);
        ctx.lineTo(ix + 5, 432);
        ctx.lineTo(ix, 452 + (ic % 2) * 8);
        ctx.closePath();
        ctx.fill();
      }
      // ユキカバリ (左。白い体に緑の松)。
      ctx.fillStyle = "rgba(240,248,240,0.95)";
      ctx.beginPath();
      ctx.arc(px(260, 0.4), 530, 20, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(60,140,80,0.95)";
      ctx.beginPath();
      ctx.moveTo(px(260, 0.4), 478);
      ctx.lineTo(px(278, 0.4), 512);
      ctx.lineTo(px(242, 0.4), 512);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#22222e";
      ctx.beginPath();
      ctx.arc(px(254, 0.4), 528, 2, 0, Math.PI * 2);
      ctx.arc(px(266, 0.4), 528, 2, 0, Math.PI * 2);
      ctx.fill();
      // ユキワラシ (右。白い円錐ドレスに赤い帯)。
      ctx.fillStyle = "rgba(240,248,255,0.95)";
      ctx.beginPath();
      ctx.moveTo(px(1050, 0.4), 500);
      ctx.lineTo(px(1072, 0.4), 556);
      ctx.lineTo(px(1028, 0.4), 556);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "rgba(220,60,60,0.95)";
      ctx.fillRect(px(1040, 0.4), 516, 20, 5);
      ctx.fillStyle = "rgba(240,248,255,0.95)";
      ctx.beginPath();
      ctx.arc(px(1050, 0.4), 494, 10, 0, Math.PI * 2);
      ctx.fill();
      // 雪の結晶 (舞い落ちる)。
      for (let s = 0; s < 12; s++) {
        const sx0 = px(bgHash(s, 61) * 1300 - 10, 0.45);
        const sy0 = wrap(560 - ((t * (20 + (s % 3) * 10) + s * 53) % 560), 0, 560);
        ctx.globalAlpha = 0.5 + 0.4 * bgHash(s, 63);
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(sx0, sy0, 2 + bgHash(s, 65) * 2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    } else if (form === "electric") {
      // コンベア (主足場の両端。外向きに流れる。矢印が t で動く)。
      ctx.save();
      for (const side of [0, 1]) {
        const bx0 = side === 0 ? px(136, 0.4) : px(884, 0.4);
        ctx.fillStyle = "rgba(40,44,60,0.95)";
        ctx.fillRect(bx0, 546, 260, 14);
        ctx.fillStyle = "rgba(255,220,80,0.95)";
        for (let a = 0; a < 4; a++) {
          const ax = bx0 + (((t * 60 + a * 65) % 260) + 260) % 260;
          ctx.beginPath();
          if (side === 0) {
            ctx.moveTo(ax, 549);
            ctx.lineTo(ax - 8, 553);
            ctx.lineTo(ax, 557);
          } else {
            ctx.moveTo(ax, 549);
            ctx.lineTo(ax + 8, 553);
            ctx.lineTo(ax, 557);
          }
          ctx.closePath();
          ctx.fill();
        }
      }
      // エレキブル (左。黄色い体に黒い縞)。
      ctx.fillStyle = "rgba(240,200,40,0.95)";
      ctx.beginPath();
      ctx.arc(px(300, 0.4), 530, 20, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(30,30,40,0.95)";
      ctx.fillRect(px(288, 0.4), 512, 24, 5);
      ctx.fillRect(px(288, 0.4), 528, 24, 5);
      ctx.fillStyle = "#22222e";
      ctx.beginPath();
      ctx.arc(px(294, 0.4), 526, 2.5, 0, Math.PI * 2);
      ctx.arc(px(306, 0.4), 526, 2.5, 0, Math.PI * 2);
      ctx.fill();
      // ジバコイル (右。灰色の円盤に磁石)。
      ctx.fillStyle = "rgba(140,150,165,0.95)";
      ctx.beginPath();
      ctx.arc(px(1050, 0.4), 528, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(40,60,120,0.95)";
      ctx.beginPath();
      ctx.arc(px(1050, 0.4), 528, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(220,60,60,0.95)";
      ctx.fillRect(px(1022, 0.4), 520, 8, 16);
      ctx.fillStyle = "rgba(40,80,200,0.95)";
      ctx.fillRect(px(1070, 0.4), 520, 8, 16);
      // 火花 (たまに光る)。
      for (let s = 0; s < 6; s++) {
        const ph = (t * 1.5 + s * 0.83) % 3;
        if (ph < 0.15) {
          ctx.globalAlpha = 1 - ph / 0.15;
          ctx.fillStyle = "#ffe95e";
          ctx.beginPath();
          ctx.arc(px(280 + s * 150, 0.4), 500 + (s % 2) * 30, 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    } else if (form === "flying") {
      // 風車 3 基 (本家: 飛行形態の背景には風車が 3 基ある。旧は 1 基だけだった)
      // と扇風機 (左)。
      ctx.save();
      const windmill = (wx0: number, wy0: number, s: number) => {
        ctx.fillStyle = "rgba(120,90,60,0.95)";
        ctx.fillRect(wx0 - 13 * s, wy0, 26 * s, 180 * s);
        ctx.strokeStyle = "rgba(240,235,220,0.95)";
        ctx.lineWidth = 7 * s;
        for (let b = 0; b < 4; b++) {
          const a = t * 0.8 + (b * Math.PI) / 2;
          ctx.beginPath();
          ctx.moveTo(wx0, wy0);
          ctx.lineTo(wx0 + Math.cos(a) * 52 * s, wy0 + Math.sin(a) * 52 * s);
          ctx.stroke();
        }
        ctx.fillStyle = "rgba(240,235,220,0.95)";
        ctx.beginPath();
        ctx.arc(wx0, wy0, 9 * s, 0, Math.PI * 2);
        ctx.fill();
      };
      windmill(px(180, 0.4), 420, 0.7);
      windmill(px(640, 0.4), 400, 0.85);
      windmill(px(1113, 0.4), 380, 1);
      // 扇風機 (左。羽根が回る)。
      const fx0 = px(220, 0.4);
      ctx.fillStyle = "rgba(80,90,110,0.95)";
      ctx.fillRect(fx0 - 4, 500, 8, 60);
      ctx.beginPath();
      ctx.arc(fx0, 490, 26, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(200,220,255,0.9)";
      ctx.lineWidth = 4;
      for (let b = 0; b < 3; b++) {
        const a = -t * 2 + (b * Math.PI * 2) / 3;
        ctx.beginPath();
        ctx.moveTo(fx0, 490);
        ctx.lineTo(fx0 + Math.cos(a) * 20, 490 + Math.sin(a) * 20);
        ctx.stroke();
      }
      // フワンテ (紫の風船。ゆっくり上下する)。
      const fdy = Math.sin(t * 0.7) * 8;
      ctx.fillStyle = "rgba(150,110,200,0.95)";
      ctx.beginPath();
      ctx.arc(px(420, 0.4), 430 + fdy, 20, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(150,110,200,0.9)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px(420, 0.4), 450 + fdy);
      ctx.lineTo(px(420, 0.4), 478 + fdy);
      ctx.stroke();
      // ホーホー (茶色いフクロウ)。
      ctx.fillStyle = "rgba(150,110,80,0.95)";
      ctx.beginPath();
      ctx.arc(px(640, 0.4), 530, 18, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(px(634, 0.4), 526, 6, 0, Math.PI * 2);
      ctx.arc(px(646, 0.4), 526, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#22222e";
      ctx.beginPath();
      ctx.arc(px(634, 0.4), 526, 2.5, 0, Math.PI * 2);
      ctx.arc(px(646, 0.4), 526, 2.5, 0, Math.PI * 2);
      ctx.fill();
      // エアームド (灰色の鳥。赤い翼)。
      ctx.fillStyle = "rgba(170,175,185,0.95)";
      ctx.beginPath();
      ctx.ellipse(px(850, 0.4), 480, 22, 12, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(200,60,60,0.95)";
      ctx.beginPath();
      ctx.moveTo(px(850, 0.4), 476);
      ctx.lineTo(px(880, 0.4), 460);
      ctx.lineTo(px(872, 0.4), 486);
      ctx.closePath();
      ctx.fill();
      // V-2201-NEW6: ホッピップ (本家 SmashWiki「Pokémon Stadium 2」: 飛行形態では
      // フワンテ・ホッピップ・エアームドが飛ぶ。ピンクの体に緑の葉っぱ)。
      const hopY = 450 + Math.sin(t * 0.9) * 10;
      const hopX = px(980, 0.4);
      ctx.fillStyle = "rgba(240,140,170,0.95)";
      ctx.beginPath();
      ctx.arc(hopX, hopY, 13, 0, Math.PI * 2);
      ctx.fill();
      // 頭の葉っぱ (プロペラのようにゆっくり回る)。
      const leafA = t * 1.2;
      ctx.strokeStyle = "rgba(60,160,80,0.95)";
      ctx.lineWidth = 3;
      for (let b = 0; b < 2; b++) {
        const la = leafA + b * Math.PI;
        ctx.beginPath();
        ctx.moveTo(hopX, hopY - 12);
        ctx.lineTo(hopX + Math.cos(la) * 12, hopY - 12 + Math.sin(la) * 5);
        ctx.stroke();
      }
      ctx.fillStyle = "#22222e";
      ctx.beginPath();
      ctx.arc(hopX - 4, hopY - 2, 1.8, 0, Math.PI * 2);
      ctx.arc(hopX + 4, hopY - 2, 1.8, 0, Math.PI * 2);
      ctx.fill();
      // 上昇気流の粒子 (下から上へ流れる)。
      for (let s = 0; s < 14; s++) {
        const sx0 = px(bgHash(s, 71) * 1300 - 10, 0.45);
        const sy0 = wrap(560 - ((t * (30 + (s % 4) * 12) + s * 41) % 560), 0, 560);
        ctx.globalAlpha = 0.35 + 0.35 * bgHash(s, 73);
        ctx.fillStyle = "#dff3ff";
        ctx.beginPath();
        ctx.arc(sx0, sy0, 1.5 + bgHash(s, 75) * 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    // 観客席: 下部に光る点々 (きらめく)。
    ctx.save();
    for (let i = 0; i < 90; i++) {
      const x = bgHash(i, 41) * 1500 - 110;
      const y = 600 + bgHash(i, 43) * 90;
      const tw = 0.3 + 0.7 * Math.abs(Math.sin(t * 1.5 + i * 0.7));
      ctx.globalAlpha = tw * 0.8;
      ctx.fillStyle = i % 5 === 0 ? "#ffd60a" : i % 5 === 1 ? "#67e8f9" : "#ffffff";
      ctx.fillRect(px(x, 0.55), y, 3, 3);
    }
    ctx.restore();
  } else if (stageId === "steps") {
    // 段差: 明るい空、山々、雲、鳥。
    // 山 (2層)。
    ctx.save();
    ctx.fillStyle = "rgba(120,160,210,0.75)";
    ctx.beginPath();
    ctx.moveTo(-500, 640);
    for (let i = 0; i <= 6; i++) {
      const bx = px(-100 + i * 260, 0.2);
      ctx.lineTo(bx, py(330 + (i % 2) * 60, 0.2));
      ctx.lineTo(bx + 130, 640);
    }
    ctx.lineTo(1800, 640);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "rgba(70,110,170,0.85)";
    ctx.beginPath();
    ctx.moveTo(-500, 640);
    for (let i = 0; i <= 5; i++) {
      const bx = px(40 + i * 300, 0.45);
      ctx.lineTo(bx, py(430 + (i % 2) * 50, 0.45));
      ctx.lineTo(bx + 150, 640);
    }
    ctx.lineTo(1800, 640);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    // 段差の岩棚 (階段状の岩。ステージ名の由来)。
    for (let s = 0; s < 2; s++) {
      const tx0 = px(s === 0 ? 90 : 1150, 0.5);
      const ty0 = py(600, 0.5);
      ctx.save();
      ctx.fillStyle = "rgba(122,102,82,0.92)";
      for (let st = 0; st < 3; st++) {
        const w = 150 - st * 34;
        ctx.fillRect(tx0 - w / 2, ty0 - 34 - st * 34, w, 34);
      }
      // 棚の上の草。
      ctx.fillStyle = "rgba(96,168,84,0.95)";
      for (let st = 0; st < 3; st++) {
        const w = 150 - st * 34;
        ctx.fillRect(tx0 - w / 2, ty0 - 34 - st * 34, w, 7);
      }
      ctx.restore();
    }
    // 山肌の草 (稜線に生える草の房)。
    ctx.save();
    ctx.fillStyle = "rgba(96,168,84,0.85)";
    for (let i = 0; i < 8; i++) {
      const gx0 = px(60 + i * 160, 0.2);
      const gy0 = py(330 + (i % 2) * 60, 0.2);
      ctx.beginPath();
      ctx.moveTo(gx0 - 8, gy0);
      ctx.lineTo(gx0 - 3, gy0 - 12);
      ctx.lineTo(gx0 + 2, gy0);
      ctx.lineTo(gx0 + 7, gy0 - 10);
      ctx.lineTo(gx0 + 12, gy0);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    // 滝 (遠くの山から流れ落ちる)。
    ctx.save();
    const wx2 = px(860, 0.2);
    for (let k = 0; k < 5; k++) {
      const wy2 = 430 + ((t * 90 + k * 46) % 180);
      ctx.globalAlpha = 0.45 - (wy2 - 430) / 450;
      ctx.fillStyle = "#cfeeff";
      ctx.fillRect(wx2, py(wy2, 0.2), 4, 26);
    }
    ctx.restore();
    // ワイズピーの木 (夢の国。風を吹かせる大木。顔つき)。
    // 風の周期はエンジンと同じ 24 秒周期・5 秒吹く。向きと吹く窓はエンジン
    // (state.windDir / fightTime) と同じにする (G-STAGE-NEW2: 人数の多い側へ。
    // 同数ならランダム)。info が無い古い呼び出しでは従来の交互表示に fallback。
    const wT = info?.fightTime ?? t;
    const wCyc = Math.floor(wT / 24);
    const wPh = wT - wCyc * 24;
    const wDir = info?.windDir ?? (wCyc % 2 === 0 ? -1 : 1);
    const wBlow = wPh < 5 && wDir !== 0;
    const wK = wBlow ? Math.min(1, wPh / 1.5) * (wPh > 4 ? Math.max(0, 5 - wPh) : 1) : 0;
    const tx0 = px(300, 0.3);
    const ty0 = py(640, 0.3);
    ctx.save();
    // 幹。
    ctx.fillStyle = "rgba(96,64,32,0.95)";
    ctx.beginPath();
    ctx.moveTo(tx0 - 42, ty0);
    ctx.lineTo(tx0 - 30, ty0 - 260);
    ctx.lineTo(tx0 + 30, ty0 - 260);
    ctx.lineTo(tx0 + 42, ty0);
    ctx.closePath();
    ctx.fill();
    // 枝。
    ctx.strokeStyle = "rgba(96,64,32,0.95)";
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.moveTo(tx0, ty0 - 240);
    ctx.lineTo(tx0 - 90, ty0 - 310);
    ctx.moveTo(tx0, ty0 - 250);
    ctx.lineTo(tx0 + 90, ty0 - 300);
    ctx.stroke();
    // 葉 (風で揺れる)。
    const sway = wBlow ? Math.sin(t * 6) * 6 * wK * wDir : Math.sin(t * 1.2) * 3;
    ctx.fillStyle = "rgba(46,139,74,0.95)";
    ctx.beginPath();
    ctx.arc(tx0 - 60 + sway, ty0 - 300, 52, 0, Math.PI * 2);
    ctx.arc(tx0 + 60 + sway, ty0 - 300, 52, 0, Math.PI * 2);
    ctx.arc(tx0 + sway, ty0 - 340, 62, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(34,110,58,0.9)";
    ctx.beginPath();
    ctx.arc(tx0 - 40 + sway, ty0 - 280, 26, 0, Math.PI * 2);
    ctx.arc(tx0 + 44 + sway, ty0 - 282, 24, 0, Math.PI * 2);
    ctx.fill();
    // 顔 (目と口。風を吹くときは頬をふくらませ、口をすぼめる)。
    const puff = wBlow ? 1 + 0.35 * wK : 1;
    ctx.fillStyle = "#141226";
    ctx.beginPath();
    ctx.arc(tx0 - 16, ty0 - 170, 5, 0, Math.PI * 2);
    ctx.arc(tx0 + 16, ty0 - 170, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(255,220,140,0.9)";
    ctx.beginPath();
    ctx.arc(tx0 - 24, ty0 - 152, 4 * puff, 0, Math.PI * 2);
    ctx.arc(tx0 + 24, ty0 - 152, 4 * puff, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#141226";
    ctx.lineWidth = 3;
    ctx.beginPath();
    if (wBlow) {
      ctx.arc(tx0, ty0 - 138, 5, 0, Math.PI * 2);
    } else {
      ctx.arc(tx0, ty0 - 146, 10, 0.15 * Math.PI, 0.85 * Math.PI);
    }
    ctx.stroke();
    ctx.restore();
    // 風の筋 (吹いている間だけ。風向きに横に流れる白い筋)。
    if (wBlow) {
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.5)";
      ctx.lineWidth = 2.5;
      for (let i = 0; i < 5; i++) {
        const wy = 300 + i * 62 + Math.sin(t * 2 + i) * 10;
        const wx = wDir === 1
          ? wrap(-200 + ((t * 420 + i * 260) % 1700), -200, 1500)
          : wrap(1500 - ((t * 420 + i * 260) % 1700), -200, 1500);
        ctx.globalAlpha = 0.55 * wK;
        ctx.beginPath();
        ctx.moveTo(wx, wy);
        ctx.lineTo(wx + wDir * 90, wy + Math.sin(t * 3 + i) * 6);
        ctx.stroke();
      }
      ctx.restore();
    }
    // 舞う葉 (風で飛ぶ葉。吹いていない間はゆっくり落ちる葉)。
    ctx.save();
    for (let i = 0; i < 6; i++) {
      const lx = wBlow
        ? wrap(tx0 + (wDir === 1 ? -200 : 200) + wDir * ((t * 260 + i * 190) % 1100), -100, 1400)
        : wrap(tx0 - 80 + bgHash(i, 61) * 220, -100, 1400);
      const ly = wBlow
        ? 300 + ((i * 67 + t * 40) % 320)
        : wrap(240 + ((t * (14 + i * 3) + i * 90) % 380), 200, 640);
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = i % 2 === 0 ? "#3f9e4d" : "#7cc24a";
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(Math.sin(t * 4 + i * 2) * 0.9);
      ctx.beginPath();
      ctx.ellipse(0, 0, 7, 4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
    cloud(wrap(200 + t * 11, -260, 1560), 110, 1.1, 0.9);
    cloud(wrap(800 + t * 9, -260, 1560), 170, 1.3, 0.85);
    cloud(wrap(1250 + t * 13, -260, 1560), 80, 0.8, 0.8);
    birds(3, 130, 10);
  } else {
    cloud(wrap(200 + t * 12, -260, 1560), 150, 1.1, 0.8);
    cloud(wrap(900 + t * 9, -260, 1560), 90, 0.9, 0.7);
    stars(30, 260, 0.7);
  }
}

// 画面外ルーペ用の簡易ミニファイター (キャラ色の体 + 目 + 足。表示と同じ大きさで描く)。
function drawMiniFighter(ctx: CanvasRenderingContext2D, charId: string, cx: number, feetY: number, h: number, facing: number) {
  const ch = getCharacter(charId);
  const w = h * 0.62;
  const x = cx - w / 2;
  const y = feetY - h;
  const g = ctx.createLinearGradient(x, y, x + w, y + h);
  g.addColorStop(0, ch.colors.main);
  g.addColorStop(1, "#ffffff");
  ctx.save();
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(x + 10, y);
  ctx.lineTo(x + w - 10, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + 10);
  ctx.lineTo(x + w, y + h - 10);
  ctx.quadraticCurveTo(x + w, y + h, x + w - 10, y + h);
  ctx.lineTo(x + 10, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - 10);
  ctx.lineTo(x, y + 10);
  ctx.quadraticCurveTo(x, y, x + 10, y);
  ctx.closePath();
  ctx.fill();
  // 目 (向いている方向に寄せる)。
  ctx.fillStyle = "#141226";
  const eyeY = y + h * 0.32;
  ctx.beginPath();
  ctx.arc(cx + facing * 4, eyeY, 3.5, 0, Math.PI * 2);
  ctx.arc(cx + facing * 14, eyeY, 3.5, 0, Math.PI * 2);
  ctx.fill();
  // 足。
  ctx.strokeStyle = "#141226";
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx - w * 0.16, y + h * 0.8);
  ctx.lineTo(cx - w * 0.22, feetY);
  ctx.moveTo(cx + w * 0.16, y + h * 0.8);
  ctx.lineTo(cx + w * 0.22, feetY);
  ctx.stroke();
  ctx.restore();
}

// 150% 以上のファイターが画面外にいるとき、画面端に円形ルーペで居場所と % を出す。
// (従来の画面外マーカーは無かったため新規。カメラの scale / 中心から画面位置を計算する)。
// 画面外ルーペ (CAMERA §33 / C3・C4): 画面外のファイターを画面端の円に表示する。
// 本家式: ダメージによらず画面外なら表示 (旧 150% ゲートは撤廃)、ブラストに近いほど小さく、
// 非常に近いと縁が黄色く点滅する。虫眼鏡ダメージはエンジン側で入る (1.2%/秒、150% で停止)。
// N-0906-J: ルーペの横矢印の色 (本家 SmashWiki「Offscreen damage」→
// 「Magnifying-Glass Damage」: P2・P4 の横矢印は暗い色、P7 は紫、P8 は
// スレート (ピンク・紫ではない)。シェブロンも同じポート色にする。
function shadeHex(hex: string, f: number): string {
  const r = Math.max(0, Math.min(255, Math.round(parseInt(hex.slice(1, 3), 16) * f)));
  const g = Math.max(0, Math.min(255, Math.round(parseInt(hex.slice(3, 5), 16) * f)));
  const b = Math.max(0, Math.min(255, Math.round(parseInt(hex.slice(5, 7), 16) * f)));
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}
function loupeArrowColor(color: string, playerId: number): string {
  if (playerId === 7) return "#a020f0"; // 紫 (本家 P7。xcord の P7 はピンク)
  if (playerId === 8) return "#64748b"; // スレート (本家 P8。xcord の P8 は紫)
  if (playerId === 2 || playerId === 4) return shadeHex(color, 0.6); // 暗い色
  return color;
}

function drawOffscreenLoupe(ctx: CanvasRenderingContext2D, f: MatchState["fighters"][number], color: string, t: number, scale: number, camX: number, camY: number, blast: { left: number; right: number; top: number; bottom: number }, blastScale: number, staminaHp?: number) {
  if (f.stocks <= 0 || f.respawn > 0) return;
  const cx = f.x + f.w / 2;
  const cy = f.y + f.h / 2;
  const sx = (cx - camX) * scale + STAGE_W / 2;
  const sy = (cy - camY) * scale + STAGE_H / 2;
  const M = 30;
  if (sx >= -M && sx <= STAGE_W + M && sy >= -M && sy <= STAGE_H + M) return;
  const lx = Math.max(70, Math.min(STAGE_W - 70, sx));
  const ly = Math.max(96, Math.min(STAGE_H - 70, sy));
  // ブラストへの近さで半径を変える (近いほど小さい。本家: ブラストに近いほど小さくなる)。
  // ブラストは blastScale でステージ中心 (640, 360) から縮む (エンジンの KO 判定と同じ式)。
  const bcx = STAGE_W / 2, bcy = STAGE_H / 2;
  const bl = bcx + (blast.left - bcx) * blastScale;
  const br = bcx + (blast.right - bcx) * blastScale;
  const bt = bcy + (blast.top - bcy) * blastScale;
  const bb = bcy + (blast.bottom - bcy) * blastScale;
  const dBlast = Math.min(cx - bl, br - cx, cy - bt, bb - cy);
  const prox = Math.max(0, Math.min(1, dBlast / 400));
  const R = 56 * (0.45 + 0.55 * prox);
  const nearBlast = prox < 0.25;
  // ルーペの円 (プレイヤー色のリング + 暗い内側)。ブラスト間際は縁が黄色く点滅する。
  ctx.save();
  ctx.fillStyle = "rgba(10,8,24,0.85)";
  ctx.beginPath();
  ctx.arc(lx, ly, R, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = nearBlast && Math.floor(t * 8) % 2 === 0 ? "#ffd60a" : color;
  ctx.stroke();
  // 中のミニファイター (表示と同じ大きさ。円でクリップする)。
  ctx.save();
  ctx.beginPath();
  ctx.arc(lx, ly, R - 3, 0, Math.PI * 2);
  ctx.clip();
  drawMiniFighter(ctx, f.charId, lx, ly + R * 0.62, f.h, f.facing);
  ctx.restore();
  // V-0906-9-R: 画面外のファイターを指す小さな三角 (本家 SmashWiki: 虫眼鏡の
  // 矢印は画面外＝ファイターのいる方向を指す。昼の「修正」で先端が画面
  // (ルーペ中心) 側を向く逆向きになっていた回帰のため、元に戻す)。
  // 位置はファイター側の円の外、先端は画面外 (ファイター方向) を向く。
  const ang = Math.atan2(sy - ly, sx - lx);
  const tx = lx + Math.cos(ang) * (R + 10);
  const ty = ly + Math.sin(ang) * (R + 10);
  // N-0906-J: 横矢印の色はポート色を本家式に調整したもの (P2・P4 は暗く、P7 は紫、P8 はスレート)。
  const arrowColor = loupeArrowColor(color, f.id);
  ctx.fillStyle = arrowColor;
  ctx.beginPath();
  ctx.moveTo(tx + Math.cos(ang) * 12, ty + Math.sin(ang) * 12);
  ctx.lineTo(tx + Math.cos(ang + 2.5) * 9, ty + Math.sin(ang + 2.5) * 9);
  ctx.lineTo(tx + Math.cos(ang - 2.5) * 9, ty + Math.sin(ang - 2.5) * 9);
  ctx.closePath();
  ctx.fill();
  // V-0906-9-R: 大きな赤い三角3連 (シェブロン。本家: ステージ方向＝画面内へ
  // 「戻れ」を示す矢印。小さい三角が画面外を指すのに対し、こちらは画面内
  // (ルーペ中心からステージ側) を指す)。ルーペの縁から内側へ3つ並べる。
  ctx.save();
  // N-0906-J: シェブロンも横矢印と同じポート色 (旧は赤固定)。
  ctx.strokeStyle = arrowColor;
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const chevDir = ang + Math.PI;
  const ux = Math.cos(chevDir), uy = Math.sin(chevDir);
  const pxn = -uy, pyn = ux;
  for (let k = 0; k < 3; k++) {
    const cd = R + 26 + k * 20;
    const ccx = lx + ux * cd;
    const ccy = ly + uy * cd;
    const s = 10;
    ctx.beginPath();
    ctx.moveTo(ccx + ux * s, ccy + uy * s);
    ctx.lineTo(ccx - ux * s * 0.6 + pxn * s * 0.9, ccy - uy * s * 0.6 + pyn * s * 0.9);
    ctx.moveTo(ccx + ux * s, ccy + uy * s);
    ctx.lineTo(ccx - ux * s * 0.6 - pxn * s * 0.9, ccy - uy * s * 0.6 - pyn * s * 0.9);
    ctx.stroke();
  }
  ctx.restore();
  // % (円の下。見やすいよう太字 + 影)。O-HP: 体力制では残り HP を出す。
  ctx.font = "900 30px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.lineWidth = 6;
  ctx.strokeStyle = "rgba(0,0,0,0.75)";
  const pct = (staminaHp ?? 0) > 0 ? `HP ${Math.max(0, Math.round(f.hp ?? 0))}` : `${f.damage.toFixed(1)}%`;
  ctx.strokeText(pct, lx, ly + R + 34);
  ctx.fillStyle = damageColor((staminaHp ?? 0) > 0 ? (staminaHp ?? 0) - (f.hp ?? 0) : f.damage);
  ctx.fillText(pct, lx, ly + R + 34);
  ctx.restore();
}

// 4点星の形 (CAMERA §33 / C10: Star KO の星)。中心 (x, y)・半径 r・色で描く。
function drawStarShape(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.quadraticCurveTo(x, y, x, y + r);
  ctx.quadraticCurveTo(x, y, x - r, y);
  ctx.quadraticCurveTo(x, y, x, y - r);
  ctx.fill();
  ctx.restore();
}

// KO 種別オーバーレイ (CAMERA §33 / C10: Star KO / Screen KO の区別)。
// Star: 画面上部で光る星 (小さくなりながら消える)。Screen: 白い閃光の円 + 星。
// 位置は koX/koY を画面座標に変換してクランプする (画面固定、見切れない)。
// 16進カラー (#rrggbb) を rgba 文字列にする (KO ブラストのグラデーション用。V-B1)。
function hexA(hex: string, a: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${a})`;
}

// KO ブラストの方向 (V-B1): ステージ中心から KO 位置への単位ベクトル。
// KO 位置が中心付近なら上向き (既に復帰済み等のフォールバック)。
function koBlastDir(kx: number, ky: number): { dx: number; dy: number } {
  const dx = kx - STAGE_W / 2;
  const dy = ky - STAGE_H / 2;
  const dl = Math.hypot(dx, dy);
  if (dl < 60) return { dx: 0, dy: -1 };
  return { dx: dx / dl, dy: dy / dl };
}

// 崖つかみパーティクル (V-B2): ledge への遷移を検出し、白い小閃光 (spark) を出す。
// sparks には sparkRef.current を渡す。prevLedge はファイター数と同じ長さの配列。
function detectLedgeGrab(
  fighters: MatchState["fighters"],
  prevLedge: boolean[],
  sparks: { x: number; y: number; life: number; max: number; big: boolean }[],
): void {
  for (let i = 0; i < fighters.length; i++) {
    const f = fighters[i];
    if (f.ledge && !prevLedge[i]) {
      if (typeof DETAIL_STATS !== "undefined") DETAIL_STATS.edgeGrabs[i] += 1; // V-T3b: 崖つかみ回数を数える。
      sparks.push({ x: f.x + f.w / 2, y: f.y + 6, life: 24, max: 24, big: false });
      sparks.push({ x: f.x + f.w / 2 - 14, y: f.y + 14, life: 20, max: 20, big: false });
      sparks.push({ x: f.x + f.w / 2 + 14, y: f.y + 14, life: 20, max: 20, big: false });
    }
    prevLedge[i] = !!f.ledge;
  }
}

// V-2106-9: 崖つかみ回数制限 (6回・テザー3回) を超えた接近で、崖端に火花だけを
// 出す (本家: 7回目以降はつかめず弾かれる。制限自体はエンジンが実装済み)。
// エンジン (fighterEngine.ts の崖つかみ判定) と同じ形状で判定する。
// fix-check のハーネスで抜き出されるため自己完結 (引数だけを使う。
// モジュールレベル変数への参照なし)。
function detectLedgeGrabDenied(
  fighters: MatchState["fighters"],
  prevNear: boolean[],
  sparks: { x: number; y: number; life: number; max: number; big: boolean }[],
  mainPlatform: { x: number; y: number; w: number } | undefined,
): void {
  if (!mainPlatform) return;
  const topY = mainPlatform.y;
  const leftX = mainPlatform.x;
  const rightX = mainPlatform.x + mainPlatform.w;
  for (let i = 0; i < fighters.length; i++) {
    const f = fighters[i];
    const limit = f.tether ? 3 : 6;
    const grabs = f.tether ? f.tetherGrabs : f.ledgeGrabs;
    const cx = f.x + f.w / 2;
    const reachX = f.tether ? 220 : f.w / 2 + 30;
    const reachY = f.tether ? 160 : 56;
    // 左右どちらの崖端に近いか (前側は reach 全幅、後ろ側は 0.6 倍)。
    let near = false;
    let edgeX = 0;
    for (const [ex, dir] of [[leftX, -1], [rightX, 1]] as const) {
      const front = f.facing === dir;
      const rx = front ? reachX : reachX * 0.6;
      if (Math.abs(cx - ex) < rx && f.y > topY - 24 && f.y < topY + reachY) {
        near = true;
        edgeX = ex;
        break;
      }
    }
    if (near && !prevNear[i] && grabs >= limit && !f.ledge && !f.grounded && f.respawn <= 0 && f.stocks > 0) {
      sparks.push({ x: edgeX, y: topY + 6, life: 24, max: 24, big: false });
      sparks.push({ x: edgeX - 14, y: topY + 14, life: 20, max: 20, big: false });
      sparks.push({ x: edgeX + 14, y: topY + 14, life: 20, max: 20, big: false });
    }
    prevNear[i] = near;
  }
}

// ダークダイブ頂点の爆発 (V-E29。本家: 運んでいる相手と一緒に頂点まで上昇し、
// そこで暗い爆発が起きてから落下する)。上昇 (vy < 0) から落下 (vy >= 0) への
// 切り替わりを、運んでいる間だけ検出して暗属性の大きな火花を出す。運んでいる
// 相手がいない空振り時は出さない (空振りは切り上げだけで爆発しない)。
const prevDarkDiveById = new Map<number, { vy: number; carrying: boolean }>();
function detectDarkDiveBurst(
  m: MatchState,
  sparks: { x: number; y: number; life: number; max: number; big: boolean; effect?: HitEffect }[],
): void {
  for (const f of m.fighters) {
    const prev = prevDarkDiveById.get(f.id);
    const diving = f.charId === "ganondorf" && f.attack?.kind === "upB";
    const carrying = diving && (commandGrabOf(f) != null || f.grabbing != null);
    if (prev && prev.carrying && prev.vy < -50 && f.vy >= -50) {
      sparks.push({ x: f.x + f.w / 2, y: f.y + f.h * 0.35, life: 36, max: 36, big: true, effect: "darkness" });
      sparks.push({ x: f.x + f.w / 2, y: f.y + f.h * 0.35, life: 30, max: 30, big: true, effect: "darkness" });
    }
    if (diving) prevDarkDiveById.set(f.id, { vy: f.vy, carrying });
    else prevDarkDiveById.delete(f.id);
  }
}

function drawKoKindOverlay(ctx: CanvasRenderingContext2D, m: MatchState, scale: number, cx: number, cy: number, colors: string[]) {
  for (const f of m.fighters) {
    if (!f.koKind || f.respawn <= 0) continue;
    const sx = Math.max(50, Math.min(STAGE_W - 50, (f.koX - cx) * scale + STAGE_W / 2));
    const sy = Math.max(50, Math.min(STAGE_H - 50, (f.koY - cy) * scale + STAGE_H / 2));
    const dur = f.koKind === "star" ? 2.0 : 1.2;
    const p = Math.min(1, Math.max(0, 1 - f.respawn / dur));
    if (f.koKind === "star") {
      // スターKO (V-KO1。本家 SmashWiki「Star KO」: 約 2 秒で最長の KO。Ultimate
      // の星は紫色で、キャラが遠ざかりながら縮み、最後にきらめいて消える)。
      // V-2201-NEW3: 本体も横向きにタンブルしながら縮んで遠ざかる (本家: 多くの
      // キャラは横向きのタンブルで、飛ぶほど縮む。ベクター体で描く。フレーム絵は使わない)。
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - p);
      ctx.translate(sx, sy);
      const koScale = Math.max(0.3, 1 - p * 0.65);
      // V-2209-NEW2: 前向きスピンの例外キャラ (本家 SmashWiki「Star KO」:
      // Mr. Game & Watch・クラウド・カムイ・ガオガエン・リドリー・インクリング・
      // シュルク・ジョーカー・ミェンミェン・ホムラ・ヒカリ・ソラは通常のタンブル
      // 通り前向きにスピンする。他は横向きタンブル。xcord のロースターでは
      // ジョーカーのみ該当)。
      if (f.charId === "joker") {
        ctx.rotate(p * Math.PI * 4);
        ctx.scale(koScale, koScale);
      } else {
        const koFlip = Math.cos(p * Math.PI * 4);
        ctx.rotate(Math.sin(p * Math.PI * 3) * 0.45);
        ctx.scale(koScale * Math.max(0.3, Math.abs(koFlip)) * (koFlip < 0 ? -1 : 1), koScale);
      }
      drawFighterConditionBack(ctx, f, 0, 0, m.time);
      drawCharacter(ctx, f.charId, 0, 0, f.h, f.facing, m.time, "idle", computeFighterAnim(f, m.time));
      drawFighterConditionFront(ctx, f, 0, 0, m.time, f.facing, false);
      ctx.restore();
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - p);
      drawStarShape(ctx, sx, sy, 26 * (1 - p * 0.6), "#c084fc");
      ctx.restore();
      // きらめき (終盤 15%): 4 点星が縮んで消える (星が瞬いて消える本家の〆)。
      if (p > 0.85) {
        const tp = (p - 0.85) / 0.15;
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - tp);
        drawStarShape(ctx, sx, sy, 16 * (1 - tp) + 3, "#ffffff");
        ctx.restore();
      }
    } else if (f.koKind === "screen") {
      // 画面KO (V-KO2。本家 SmashWiki「Screen KO」: 画面に激突し、少し止まって
      // から滑り落ちる。スターKOより速い約 1.2 秒)。激突の白フラッシュ＋滑落。
      // V-1706-11: 静止フェーズを区別する (最初の 25% は張り付いたまま動かず、
      // その後滑り落ちる。旧は最初から線形に滑っていた)。
      // V-0906-5: 重量級 (クッパ・DK・クルール) は滑り落ちず後ろに倒れる
      // (本家 SmashWiki「Screen KO」)。星＋円を後方へ弧を描いて倒す
      // (下へは半分だけ・横へ後ろ向きにずれ・星を回転)。
      const heavyFall = f.charId === "bowser" || f.charId === "donkeyKong" || f.charId === "krool";
      const slideP = p < 0.25 ? 0 : (p - 0.25) / 0.75;
      const slideY = heavyFall ? Math.min(70, slideP * 70) : Math.min(140, slideP * 140);
      const sx2 = sx + (heavyFall ? -f.facing * Math.min(56, slideP * 56) : 0);
      const sy2 = Math.min(STAGE_H - 30, sy + slideY);
      const topple = heavyFall ? slideP * 0.9 : 0; // 後ろへの倒れ角 (最大約 52°)
      if (p < 0.12) {
        ctx.save();
        ctx.globalAlpha = (1 - p / 0.12) * 0.55;
        const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, 130);
        g.addColorStop(0, "rgba(255,255,255,0.9)");
        g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(sx, sy, 130, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      // N-0106-A: 画面KOはキャラが画面に張り付く (本家 SmashWiki「Screen KO」:
      // シュルクとセフィロスだけが背中から画面に激突する。xcord のロスターでは
      // セフィロスのみ)。張り付きフェーズ (p<0.25) から滑落の前半 (p<0.6) まで
      // 体を画面に押し付けた形で描く (横を潰して平たく見せる。専用の平たいモデル
      // ではないため近似。V-1706-11 は別途残る)。セフィロスは背中向き: 向きを
      // 反転し、片翼 (体の後ろの描画) を体の手前に描いて背中側をカメラに向ける。
      // 翼が未発動のときは反転した体だけが背中の目印になる。
      if (p < 0.6) {
        const backFirst = f.charId === "sephiroth";
        const koFacing = (f.facing === 1 ? -1 : 1) as 1 | -1;
        const bodyA = p < 0.25 ? 0.95 : 0.95 * (1 - (p - 0.25) / 0.35);
        ctx.save();
        ctx.globalAlpha = Math.max(0, bodyA);
        ctx.translate(sx2, sy2);
        if (heavyFall) ctx.rotate(topple * -f.facing);
        // V-2911-NEW197: 画面KOの専用モデル近似 (本家 SmashWiki「Screen KO」:
        // マリオ・ドクターマリオは頭だけ、カービィ・ピカチュウは全身が平たく
        // 潰れた専用モデル。ロスターにドクターマリオはいないため対象は3キャラ)。
        // 専用アートは作らず既存描画の変形で近似する。マリオは頭部だけを残し
        // (頭頂から 45% でクリップし体を描かない)、さらに強く潰す。
        // カービィ・ピカチュウは全身を 0.66 より平たく潰す (横 0.45・縦 0.85)。
        // 重量級の後ろ倒れ・セフィロスの背中向きは既存通り。
        const flatHeadOnly = f.charId === "mario";
        const flatFull = f.charId === "kirby" || f.charId === "pikachu";
        if (flatHeadOnly) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(-f.h, -f.h / 2 - 4, f.h * 2, f.h * 0.45);
          ctx.clip();
        }
        if (flatHeadOnly) ctx.scale(0.4, 0.75);
        else if (flatFull) ctx.scale(0.45, 0.85);
        else ctx.scale(0.66, 1);
        if (backFirst) {
          drawFighterConditionFront(ctx, f, 0, 0, m.time, koFacing, false);
          drawCharacter(ctx, f.charId, 0, 0, f.h, koFacing, m.time, "idle", computeFighterAnim(f, m.time));
          drawFighterConditionBack(ctx, { ...f, facing: koFacing }, 0, 0, m.time);
        } else {
          drawFighterConditionBack(ctx, f, 0, 0, m.time);
          drawCharacter(ctx, f.charId, 0, 0, f.h, f.facing, m.time, "idle", computeFighterAnim(f, m.time));
          drawFighterConditionFront(ctx, f, 0, 0, m.time, f.facing, false);
        }
        if (flatHeadOnly) ctx.restore(); // V-2911-NEW197: 頭部クリップ用 save の対応。
        ctx.restore();
      }
      ctx.save();
      ctx.globalAlpha = Math.max(0, 0.8 * (1 - p));
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(sx2, sy2, 12 + p * 60, 0, Math.PI * 2);
      ctx.stroke();
      if (heavyFall) {
        ctx.save();
        ctx.translate(sx2, sy2);
        ctx.rotate(topple * -f.facing);
        drawStarShape(ctx, 0, 0, 34 * (1 - p * 0.5), "#ffffff");
        ctx.restore();
      } else {
        drawStarShape(ctx, sx2, sy2, 34 * (1 - p * 0.5), "#ffffff");
      }
      ctx.restore();
      // V-1706-11: 最後は下ブラストラインからのポート色の爆発 (本家: アニメーションの
      // 最後にブラストKOの色付き爆発が下ブラストラインの外側に現れる。旧は白い星＋
      // 白い円だけだった)。終盤 20% で下端からポート色の放射が広がる。
      if (p > 0.8) {
        const bp = (p - 0.8) / 0.2;
        const col = colors[f.id - 1] ?? "#ffffff";
        const bx = sx2; // V-0906-5: 重量級は倒れた先で爆発する。
        const by = STAGE_H - 8;
        ctx.save();
        ctx.globalAlpha = Math.max(0, 0.9 * (1 - bp));
        const bg = ctx.createRadialGradient(bx, by, 0, bx, by, 60 + bp * 160);
        bg.addColorStop(0, "#ffffff");
        bg.addColorStop(0.35, col);
        bg.addColorStop(1, hexA(col, 0));
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(bx, by, 60 + bp * 160, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    } else if (f.koKind === "blast") {
      // ブラストKO (V-K3。本家 SmashWiki「KO」: 横・下ブラスト越えの撃墜時は
      // 撃墜方向へ伸びるポート色の巨大なカラフルブラストが出る)。KO位置から
      // 撃墜方向へポート色の放射グラデーションを描く。
      const col = colors[f.id - 1] ?? "#ffffff";
      const { dx, dy } = koBlastDir(f.koX, f.koY);
      const ang = Math.atan2(dy, dx);
      const len = 340 * (1 - p * 0.35);
      const wid = 150 * (1 - p * 0.3);
      ctx.save();
      ctx.globalAlpha = Math.max(0, 0.9 * (1 - p));
      ctx.translate(sx, sy);
      ctx.rotate(ang);
      const fg = ctx.createLinearGradient(0, 0, len, 0);
      fg.addColorStop(0, "#ffffff");
      fg.addColorStop(0.3, col);
      fg.addColorStop(1, hexA(col, 0));
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.moveTo(0, -wid / 2);
      ctx.quadraticCurveTo(len * 0.45, -wid * 0.62, len, 0);
      ctx.quadraticCurveTo(len * 0.45, wid * 0.62, 0, wid / 2);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      // 中心の放射グロー (ポート色)。
      ctx.save();
      ctx.globalAlpha = Math.max(0, 0.55 * (1 - p));
      const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, 170);
      glow.addColorStop(0, hexA(col, 0.8));
      glow.addColorStop(1, hexA(col, 0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(sx, sy, 170, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}

// 復帰台の降下 (V-RP1。本家 SmashWiki「Revival platform」): KO 演出の後、台は
// ステージ中央上空から降りてくる。復活直後の 0.55 秒 (33F) で上空 260px から
// スポーン位置まで ease-out で降りる (判断値。エンジンに降下状態はないため UI 側で近似)。
const PLATFORM_DESCENT_S = 0.55;
const PLATFORM_DESCENT_PX = 260;
function platformDescentDy(ageS: number): number {
  if (ageS >= PLATFORM_DESCENT_S) return 0;
  const p = Math.max(0, ageS / PLATFORM_DESCENT_S);
  const e = 1 - Math.pow(1 - p, 3); // easeOutCubic: 速く降りてゆっくり止まる。
  return -(1 - e) * PLATFORM_DESCENT_PX;
}

// 復帰台の描画 (V-RP1。画面固定座標で描くため 2D・3D 両方で出る)。金色の台。
// p = 残り時間の割合 (platformT / 5.0)。Smash 4 式に、残り時間で台の一部が
// 黄→赤に変わる (本家 SmashWiki「Revival platform」)。
function drawRevivalPlatform(ctx: CanvasRenderingContext2D, sx: number, sy: number, w: number, p: number, color: string) {
  const h = Math.max(8, w * 0.11);
  const remain = Math.max(0, Math.min(1, p));
  const timerColor = remain > 0.4 ? "#ffe45c" : remain > 0.2 ? "#ff9a1a" : "#ff3b30";
  ctx.save();
  // 台の下の柔らかい光 (ポート色)。
  const glow = ctx.createRadialGradient(sx, sy + h, 0, sx, sy + h, w * 0.75);
  glow.addColorStop(0, hexA(color, 0.35));
  glow.addColorStop(1, hexA(color, 0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(sx, sy + h, w * 0.75, 0, Math.PI * 2);
  ctx.fill();
  // 台の本体 (金色グラデーション)。
  const g = ctx.createLinearGradient(0, sy - h / 2, 0, sy + h / 2);
  g.addColorStop(0, "#fff3a0");
  g.addColorStop(0.45, "#ffd60a");
  g.addColorStop(1, "#c88a00");
  ctx.fillStyle = g;
  rr(ctx, sx - w / 2, sy - h / 2, w, h, h / 2);
  ctx.strokeStyle = "rgba(120,72,0,0.55)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // 残り時間ゲージ (台の上面に黄→赤の帯。残量で幅が縮む)。
  ctx.fillStyle = timerColor;
  rr(ctx, sx - w / 2 + 3, sy - h / 2 + 2, Math.max(0, (w - 6) * remain), Math.max(2, h * 0.28), 2);
  // 台の下部の支え (短い脚 2 本)。
  ctx.fillStyle = "#a86e00";
  ctx.fillRect(sx - w * 0.28, sy + h / 2 - 1, w * 0.07, h * 0.9);
  ctx.fillRect(sx + w * 0.21, sy + h / 2 - 1, w * 0.07, h * 0.9);
  ctx.restore();
}

// V-2706-NEW39: レーダーの表示側のラッチ (本家: 表示中は位置を変えない。SmashWiki「Radar」)。
// 画面外のファイターがいなくなったら null に戻す (drawRadar 内で解除)。
let radarSideLatch: "left" | "right" | null = null;

// レーダー (CAMERA §33 / C3): 画面隅のミニマップ。ブラストゾーン・カメラ範囲・各キャラの位置 (ポート色のダイヤ)。
// 画面外のファイターがいるときだけ表示する (SmashWiki「Radar」)。
// 本家仕様: 上部の隅・画面外に出た側に表示 (表示中は位置固定)。Large (既定) は
// 画面幅・高さの約25% (1920x1080 実機画面で実測 463x267px、1280x720 で 330x185px)。
// Small は Large の 2/3 (本家の Small/Large 比は未確認のため暫定)。灰色の半透明の箱が
// ブラストライン、内側の白い矩形がカメラ範囲。キャラはポート色のダイヤ、CPU は灰色
// (呼び出し側の colors で既に灰色にしている)。
function drawRadar(ctx: CanvasRenderingContext2D, m: MatchState, scale: number, camX: number, camY: number, colors: string[], size: "large" | "small" | "off" = "large") {
  const stage = getStageCached(m.stageId);
  const bs = m.blastLineScale ?? m.blastScale;
  const bcx = STAGE_W / 2, bcy = STAGE_H / 2;
  const bl = bcx + (stage.blast.left - bcx) * bs;
  const br = bcx + (stage.blast.right - bcx) * bs;
  const bt = bcy + (stage.blast.top - bcy) * bs;
  const bb = bcy + (stage.blast.bottom - bcy) * bs;
  // 画面外のファイターがいなければ出さない (ラッチも解除)。
  const offFighters: typeof m.fighters = [];
  for (const f of m.fighters) {
    if (f.stocks <= 0 || f.respawn > 0) continue;
    const sx = (f.x + f.w / 2 - camX) * scale + STAGE_W / 2;
    const sy = (f.y + f.h / 2 - camY) * scale + STAGE_H / 2;
    if (sx < -30 || sx > STAGE_W + 30 || sy < -30 || sy > STAGE_H + 30) offFighters.push(f);
  }
  if (offFighters.length === 0) { radarSideLatch = null; return; }
  // V-2106-15: レーダーのサイズ (本家はオプションで小さく／消せる)。OFF なら描かない。
  if (size === "off") return;
  // 配置は画面上部の隅・画面外に出た側。表示中は位置を変えないため最初に出た側をラッチする。
  if (radarSideLatch == null) {
    const f0 = offFighters[0];
    const sx0 = (f0.x + f0.w / 2 - camX) * scale + STAGE_W / 2;
    radarSideLatch = sx0 < STAGE_W / 2 ? "left" : "right";
  }
  const RW = size === "small" ? 213 : 320, RH = size === "small" ? 120 : 180;
  const RX = radarSideLatch === "left" ? 16 : STAGE_W - RW - 16, RY = 16;
  const mx = (v: number) => RX + ((v - bl) / (br - bl)) * RW;
  const my = (v: number) => RY + ((v - bt) / (bb - bt)) * RH;
  ctx.save();
  ctx.fillStyle = "rgba(128,128,128,0.45)"; // 本家: 灰色の半透明の箱がブラストライン
  ctx.fillRect(RX, RY, RW, RH);
  ctx.strokeStyle = "rgba(255,255,255,0.5)";
  ctx.lineWidth = 2;
  ctx.strokeRect(RX, RY, RW, RH);
  // ブラストゾーンは箱そのもの (赤い内枠は本家にない)。カメラ範囲 (白い矩形)。
  const vx0 = Math.max(bl, camX - 640 / scale), vx1 = Math.min(br, camX + 640 / scale);
  const vy0 = Math.max(bt, camY - 360 / scale), vy1 = Math.min(bb, camY + 360 / scale);
  ctx.strokeStyle = "rgba(255,255,255,0.85)";
  ctx.strokeRect(mx(vx0), my(vy0), Math.max(2, mx(vx1) - mx(vx0)), Math.max(2, my(vy1) - my(vy0)));
  // 各キャラの位置 (ポート色のダイヤ。SmashWiki「Radar」)。
  // V-2911-NEW210: ダイヤをレーダー矩形でクリップする (ブラストラインを大きく
  // 越えたスターKO中のキャラのダイヤが箱の外にはみ出すのを防ぐ)。
  ctx.save();
  ctx.beginPath();
  ctx.rect(RX, RY, RW, RH);
  ctx.clip();
  m.fighters.forEach((f, i) => {
    if (f.stocks <= 0) return;
    // V-2911-NEW215: 画面KO中のキャラのダイヤは出さない (本家 Star KO 頁:
    // レーダーはスターKO中のキャラを追跡するが、画面KO中のキャラは追跡しない)。
    // スターKO (koKind === "star") は本家通り表示を残す。
    if (f.koKind === "screen" && f.respawn > 0) return;
    ctx.fillStyle = colors[i];
    const dx = mx(f.x + f.w / 2), dy = my(f.y + f.h / 2);
    ctx.beginPath();
    ctx.moveTo(dx, dy - 5);
    ctx.lineTo(dx + 5, dy);
    ctx.lineTo(dx, dy + 5);
    ctx.lineTo(dx - 5, dy);
    ctx.closePath();
    ctx.fill();
  });
  ctx.restore(); // V-2911-NEW210: ダイヤ用クリップの対応。
  ctx.restore();
}

// 画面外アイテムの簡易マーカー (CAMERA §33 / C19): 王冠・ボブ-omb が画面外にあるとき、
// 画面端に矢印だけを出す (ルーペの円は出さない)。
function drawOffscreenItemMarker(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, scale: number, camX: number, camY: number) {
  const sx = (x - camX) * scale + STAGE_W / 2;
  const sy = (y - camY) * scale + STAGE_H / 2;
  const M = 16;
  if (sx >= -M && sx <= STAGE_W + M && sy >= -M && sy <= STAGE_H + M) return;
  const lx = Math.max(24, Math.min(STAGE_W - 24, sx));
  const ly = Math.max(24, Math.min(STAGE_H - 24, sy));
  const ang = Math.atan2(sy - ly, sx - lx);
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(lx + Math.cos(ang) * 14, ly + Math.sin(ang) * 14);
  ctx.lineTo(lx + Math.cos(ang + 2.5) * 10, ly + Math.sin(ang + 2.5) * 10);
  ctx.lineTo(lx + Math.cos(ang - 2.5) * 10, ly + Math.sin(ang - 2.5) * 10);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

// 急降下中の星の軌跡 (青紫の4点星が体の後ろに流れる)。
function drawFastFallStars(ctx: CanvasRenderingContext2D, f: MatchState["fighters"][number], t: number) {
  if (!f.fastFall || f.grounded || f.stocks <= 0) return;
  // N-0906-L: 本家は星1つがキャラの横に一瞬 (SmashWiki「Fast fall」:
  // 小さく点滅する青紫色の星)。旧は 5 個の星が上に軌跡状に並んでいた。
  const cx = f.x + f.w / 2 + f.facing * (f.w / 2 + 16);
  const cy = f.y + f.h * 0.35;
  const blink = 0.5 + 0.5 * Math.sin(t * 25);
  ctx.save();
  ctx.globalAlpha = 0.25 + 0.75 * blink;
  drawStarShape(ctx, cx, cy, 9, "#a78bfa");
  drawStarShape(ctx, cx, cy, 4, "#ffffff");
  ctx.restore();
}

// サドンデス: ブラストゾーンの縮み (1 - blastScale) に比例して画面端が暗く迫る + 赤枠 + 告知。
// エンジンは blastScale を 0.72 に一度だけ変える (段階的な縮み値は無い) ため、
// ヴィネットの幅は (1 - blastScale) に比例させ、脈動で「迫る」感じを出す。
function drawSuddenDeathVignette(ctx: CanvasRenderingContext2D, suddenDeath: boolean, blastScale: number, over: boolean, t: number) {
  if (!suddenDeath || over) return;
  const shrink = Math.max(0, Math.min(1, 1 - blastScale));
  const pulse = 1 + 0.06 * Math.sin(t * 3);
  const band = shrink * 300 * pulse;
  if (band > 1) {
    // 4辺それぞれ: 矩形は画面内、グラデーションは外側が濃く内側が透明。
    const edge = (x: number, y: number, w: number, h: number, gx0: number, gy0: number, gx1: number, gy1: number) => {
      const g = ctx.createLinearGradient(gx0, gy0, gx1, gy1);
      g.addColorStop(0, "rgba(0,0,0,0.62)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.save();
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);
      ctx.restore();
    };
    edge(0, 0, band, STAGE_H, 0, 0, band, 0);
    edge(STAGE_W - band, 0, band, STAGE_H, STAGE_W, 0, STAGE_W - band, 0);
    edge(0, 0, STAGE_W, band, 0, 0, 0, band);
    edge(0, STAGE_H - band, STAGE_W, band, 0, STAGE_H, 0, STAGE_H - band);
  }
  ctx.save();
  ctx.strokeStyle = `rgba(255,46,99,${0.35 + 0.45 * shrink})`;
  ctx.lineWidth = 14;
  ctx.strokeRect(7, 7, STAGE_W - 14, STAGE_H - 14);
  // V-E31: サドンデスの炎 (下端に沿ってゆらめく炎の舌。ブラスト縮小と連動して強まる)。
  // ズームインはカメラ側に既にある (targetScale × (1 + (1 - blastScale) × 0.8)、最大 2.3 倍)。
  // V-2201-NEW8: 炎を四辺へ (本家 SmashWiki「Sudden Death」: 炎が隅から隅まで
  // 中央を囲む。旧は下端のみ)。各辺を「下端」として描くローカル座標に変換する。
  const flameH = shrink * 90;
  if (flameH > 2) {
    const flameEdge = (len: number, setup: () => void) => {
      ctx.save();
      setup();
      const tongues = Math.max(10, Math.round(len / 55));
      for (let i = 0; i < tongues; i++) {
        const seed = Math.sin(i * 127.1 + 311.7) * 43758.5453;
        const frac = seed - Math.floor(seed);
        const x0 = (i + 0.5) * (len / tongues);
        const w = (len / tongues) * 0.9;
        const h = flameH * (0.55 + 0.45 * Math.sin(t * 7 + i * 2.3 + frac * 6.28));
        const g = ctx.createLinearGradient(0, h, 0, 0);
        g.addColorStop(0, "rgba(255,220,0,0)");
        g.addColorStop(0.35, "rgba(255,140,0,0.55)");
        g.addColorStop(1, "rgba(255,60,0,0.85)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(x0 - w / 2, 0);
        ctx.quadraticCurveTo(x0 - w * 0.2, h * 0.7, x0 + Math.sin(t * 5 + i * 1.7) * 6, h);
        ctx.quadraticCurveTo(x0 + w * 0.2, h * 0.7, x0 + w / 2, 0);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    };
    // 下端 (従来通り)。上端は上下反転、左右は 90° 回転で同じ描画を使い回す。
    flameEdge(STAGE_W, () => { ctx.translate(0, STAGE_H); ctx.scale(1, -1); });
    flameEdge(STAGE_W, () => { ctx.translate(STAGE_W, 0); ctx.scale(-1, 1); });
    flameEdge(STAGE_H, () => { ctx.translate(0, STAGE_H); ctx.rotate(-Math.PI / 2); });
    flameEdge(STAGE_H, () => { ctx.translate(STAGE_W, 0); ctx.rotate(Math.PI / 2); });
  }
  ctx.fillStyle = "#ff2e63";
  ctx.font = "900 44px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.lineWidth = 8;
  ctx.strokeStyle = "rgba(0,0,0,0.7)";
  ctx.strokeText("サドンデス！", STAGE_W / 2, 90);
  ctx.fillText("サドンデス！", STAGE_W / 2, 90);
  ctx.restore();
}

// ボブ-omb (サドンデス 14 秒後に 1 回だけ落下してくる爆弾。黒い球体 + 導火線の火花)。
function drawBobOmb(ctx: CanvasRenderingContext2D, b: { x: number; y: number }, t: number) {
  const r = 17;
  const wob = Math.sin(t * 6) * 0.06;
  ctx.save();
  ctx.translate(b.x, b.y);
  ctx.rotate(wob);
  // 危険を知らせる赤い脈動リング。
  ctx.globalAlpha = 0.35 + 0.2 * Math.sin(t * 8);
  ctx.strokeStyle = "#ff2e63";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(0, 0, r + 7, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;
  // 体 (黒い球体 + 輪郭 + ハイライト)。
  ctx.fillStyle = "#1a1a22";
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#4a4a5e";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.beginPath();
  ctx.ellipse(-6, -7, 5, 3.5, -0.5, 0, Math.PI * 2);
  ctx.fill();
  // 目 (白目 + 黒瞳、怒り顔)。
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.ellipse(-6, -2, 4.5, 6, 0, 0, Math.PI * 2);
  ctx.ellipse(6, -2, 4.5, 6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#111118";
  ctx.beginPath();
  ctx.arc(-5, 0, 2.2, 0, Math.PI * 2);
  ctx.arc(7, 0, 2.2, 0, Math.PI * 2);
  ctx.fill();
  // 足。
  ctx.fillStyle = "#1a1a22";
  ctx.beginPath();
  ctx.ellipse(-8, r - 1, 6, 4, 0, 0, Math.PI * 2);
  ctx.ellipse(8, r - 1, 6, 4, 0, 0, Math.PI * 2);
  ctx.fill();
  // 導火線 + 火花 (t でチラつく)。
  ctx.strokeStyle = "#8a6d3b";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(0, -r + 2);
  ctx.quadraticCurveTo(6, -r - 8, 10, -r - 10);
  ctx.stroke();
  const fl = 0.7 + 0.3 * Math.sin(t * 23);
  ctx.fillStyle = `rgba(255,${Math.round(180 * fl + 40)},20,1)`;
  ctx.beginPath();
  ctx.arc(11, -r - 11, 4 + 1.5 * fl, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// 着地の土ぼこり (メテオ着地 / タンブル着地)。
type DustPuff = { x: number; y: number; vx: number; vy: number; r: number; life: number; max: number; light?: boolean; color?: string; dx?: number; dy?: number };

function spawnDustBurst(dust: DustPuff[], x: number, y: number, n: number) {
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (bgHash(i, 13) - 0.5) * 2.2;
    const sp = 40 + bgHash(i, 17) * 90;
    dust.push({
      x: x + (bgHash(i, 19) - 0.5) * 36,
      y: y - 2,
      vx: Math.cos(a) * sp,
      vy: Math.sin(a) * sp * 0.5 - 30,
      r: 5 + bgHash(i, 23) * 7,
      life: 26,
      max: 26,
    });
  }
  if (dust.length > 60) dust.splice(0, dust.length - 60);
}

// V-E33: ふっとび (タンブル) 中の煙の軌跡用の 1 粒。後ろに置かれて漂いながら
// 消える (drawDust が描く)。着地の土ぼこりと同じ DustPuff を流用する。
function spawnTumbleSmoke(dust: DustPuff[], x: number, y: number, color?: string) {
  dust.push({ x, y, vx: 0, vy: -20, r: 7, life: 20, max: 20, color });
  if (dust.length > 60) dust.splice(0, dust.length - 60);
}

// N-0906-B: 光の軌跡 (本家 SmashWiki「Knockback」: 高ふっとびでは攻撃者色の
// 太い光の軌跡が付く)。煙 (V-E33) と同じ位置に置き、吹っ飛び方向へ筋を引く。
// 光はその場に留まる (速度を持たないため drawDust の減速・上昇は適用しない)。
function spawnLightTrail(dust: DustPuff[], x: number, y: number, color: string, dx: number, dy: number) {
  dust.push({ x, y, vx: 0, vy: 0, r: 11, life: 16, max: 16, light: true, color, dx, dy });
  if (dust.length > 60) dust.splice(0, dust.length - 60);
}

function drawDust(ctx: CanvasRenderingContext2D, dust: DustPuff[]) {
  for (let i = dust.length - 1; i >= 0; i--) {
    const p = dust[i];
    p.life -= 1;
    if (!p.light) {
      p.x += p.vx * 0.016;
      p.y += p.vy * 0.016;
      p.vx *= 0.96;
      p.vy = p.vy * 0.96 - 6;
    }
    if (p.life <= 0) {
      dust.splice(i, 1);
      continue;
    }
    const k = p.life / p.max;
    // N-0906-B: 光の軌跡 (本家 SmashWiki「Knockback」: 高ふっとびでは攻撃者色の
    // 太い光の軌跡が付く)。煙と同じ位置に置き、吹っ飛び方向へ筋を引く。
    if (p.light) {
      ctx.save();
      ctx.globalAlpha = k * 0.8;
      ctx.strokeStyle = p.color ?? "#ffffff";
      ctx.lineWidth = Math.max(2, p.r * 0.5 * k);
      ctx.lineCap = "round";
      const lx = p.dx ?? 1, ly = p.dy ?? 0;
      ctx.beginPath();
      ctx.moveTo(p.x - lx * p.r * 1.1, p.y - ly * p.r * 1.1);
      ctx.lineTo(p.x + lx * p.r * 1.1, p.y + ly * p.r * 1.1);
      ctx.stroke();
      ctx.restore();
      continue;
    }
    ctx.save();
    ctx.globalAlpha = k * 0.55;
    ctx.fillStyle = p.color ?? "#d8cfc0";
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r * (1.6 - k * 0.6), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

// 着地判定: メテオ被弾 (vy>300 のヒット) から 0.5 秒以内の着地、
// または前フレームまでタンブル/ヒットストゥン中で速く落ちて着地したときに土ぼこりを出す。
// (HitEvent にメテオの印は無いため、ヒット直後の vy>300 をメテオの目印に使う。
//  タンブルは着地フレームでは既に 0 になるため、前フレームの値を保持して判定する)。
function updateLandingDust(
  dust: DustPuff[],
  prev: { grounded: boolean; vy: number; vx: number; facing: number; attackKind: string | null; tumble: number; hitstun: number; runDustT: number }[],
  meteor: (number | null)[],
  fighters: MatchState["fighters"],
  time: number,
  colors: string[],
  finishZoomVictimId?: number | null,
) {
  fighters.forEach((f, i) => {
    // V-0906-NEW5: prev が人数分ない場合 (ローカルの 3〜4人乱闘は初期値が 2 人分)
    // はここで作る。無いまま読むと 3 人目以降で落ちる。
    let p = prev[i];
    if (!p) {
      p = { grounded: f.grounded, vy: f.vy, vx: f.vx, facing: f.facing, attackKind: null, tumble: 0, hitstun: 0, runDustT: 0 };
      prev[i] = p;
    }
    const landed = !p.grounded && f.grounded;
    const meteorBounce = meteor[i] != null && f.grounded && time - (meteor[i] as number) < 0.5;
    const hardTumble = landed && p.vy > 650 && (Math.abs(p.tumble) > 0.05 || p.hitstun > 0);
    if (meteorBounce || hardTumble) {
      spawnDustBurst(dust, f.x + f.w / 2, f.y + f.h, meteorBounce ? 14 : 10);
    } else if (landed) {
      // V-DUST1: 通常の着地でも小さい土煙 (本家は通常着地でもダストが出る)。
      spawnDustBurst(dust, f.x + f.w / 2, f.y + f.h, 3);
    }
    // V-E33: ふっとび中の煙の軌跡。大きなダメージを受けたときのみ、キャラの
    // 後ろ (速度の逆向き) に煙を置く。閾値は出典に数値がないため、蓄積 80%
    // 以上かつふっとび速度 500px/s 以上とした (80% 未満の弱いふっとびや
    // ゆっくりしたタンブル漂いでは出ない)。rapid 効果の技でふっとばされた
    // 場合は本家では煙が出ないが、rapid を示すフラグがファイター状態に
    // ないためその例外は実装していない。
    const tumbleSpd = Math.hypot(f.vx, f.vy);
    if (!f.grounded && f.tumble && f.damage >= 80 && tumbleSpd >= 500) {
      // KO-RED: フィニッシュズームの被害者は煙も光の軌跡も赤く染まる
      // (本家: 予測撃墜演出ではふっとばされたキャラから赤い煙／赤い軌跡が出る)。
      // 通常の煙は灰白色のまま (SmashWiki「Knockback」: 煙は灰白色で、
      // 攻撃者色なのは光の軌跡だけ)。
      const isFzVictim = finishZoomVictimId != null && f.id === finishZoomVictimId;
      spawnTumbleSmoke(dust, f.x + f.w / 2 - (f.vx / tumbleSpd) * 30, f.y + f.h / 2 - (f.vy / tumbleSpd) * 30, isFzVictim ? "#ff2a1a" : undefined);
      // N-0906-B: 光の軌跡 (本家 SmashWiki「Knockback」: 高ふっとびでは
      // 攻撃者色の太い光の軌跡が付く。煙 (V-E33) より高い閾値 1000px/s で、
      // 煙と同じ位置に攻撃者色の筋を置く)。フィニッシュズーム被害者は赤に上書き。
      if (tumbleSpd >= 1000 && (isFzVictim || f.lastHitBy != null)) {
        const atk = isFzVictim ? "#ff2a1a" : colors[f.lastHitBy - 1];
        if (atk) spawnLightTrail(dust, f.x + f.w / 2 - (f.vx / tumbleSpd) * 30, f.y + f.h / 2 - (f.vy / tumbleSpd) * 30, atk, f.vx / tumbleSpd, f.vy / tumbleSpd);
      }
    }
    // V-1706-20: ダッシュの土煙 (本家: ダッシュ開始・方向転換時に白いパフが出る)。
    // ダッシュ攻撃の発動・走り出し (|vx| が 350 を超えた瞬間)・走行中の方向転換で出す。
    const atkKind = f.attack?.kind ?? null;
    const spd = Math.abs(f.vx);
    if (f.grounded) {
      if (atkKind === "dash" && p.attackKind !== "dash") spawnDustBurst(dust, f.x + f.w / 2, f.y + f.h, 4);
      else if (spd >= 350 && Math.abs(p.vx) < 200) spawnDustBurst(dust, f.x + f.w / 2, f.y + f.h, 3);
      else if (p.facing !== f.facing && spd > 300) spawnDustBurst(dust, f.x + f.w / 2, f.y + f.h, 4);
      // V-0906-NEW5: 急停止 (走行速度 350 以上から 200 未満へ急に落ちた瞬間) でも土煙を出す。
      else if (spd < 200 && Math.abs(p.vx) >= 350) spawnDustBurst(dust, f.x + f.w / 2, f.y + f.h, 5);
      // V-0906-NEW5: 走行中の連続土煙 (0.4 秒ごとに小さいパフ。本家は走行中も土煙が続く)。
      if (spd >= 350 && time - p.runDustT >= 0.4) {
        spawnDustBurst(dust, f.x + f.w / 2, f.y + f.h, 2);
        p.runDustT = time;
      }
    }
    if (f.grounded) meteor[i] = null;
    else if (meteor[i] != null && time - (meteor[i] as number) >= 0.5) meteor[i] = null;
    p.grounded = f.grounded;
    p.vy = f.vy;
    p.vx = f.vx;
    p.facing = f.facing;
    p.attackKind = atkKind;
    p.tumble = computeFighterAnim(f, time).tumble;
    p.hitstun = f.hitstun;
  });
}


// ---- キャラクターのオリジナル Canvas ベクターアート ----
// 公式スプライトは使わない。色と形で見分けがつくシンプルな描画。
// 基準座標: 中心 (0,0)、身長 66、幅 46。右向き基準で描く。
type Ctx = CanvasRenderingContext2D;

function circle(ctx: Ctx, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function ellipse(ctx: Ctx, x: number, y: number, rx: number, ry: number, rot = 0) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2);
  ctx.fill();
}

function rr(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
  ctx.fill();
}

function drawEyes(ctx: Ctx, x1: number, x2: number, y: number, dizzy: boolean, r = 2.6, blink = 0, shocked = false) {
  if (shocked) {
    // V-2201-NEW4: 驚いた目 (フィニッシュズーム中。本家 SmashWiki「Special Zoom」:
    // フィニッシュズームを発動する攻撃を受けたキャラは驚いた表情になる)。
    // 白目を大きく・瞳を小さくして見開いた目にする。瞬き・ぐるぐる目より優先する。
    ctx.fillStyle = "#ffffff";
    circle(ctx, x1, y, r * 1.5);
    circle(ctx, x2, y, r * 1.5);
    ctx.fillStyle = "#141226";
    circle(ctx, x1, y + r * 0.2, r * 0.55);
    circle(ctx, x2, y + r * 0.2, r * 0.55);
    return;
  }
  if (blink > 0.5) {
    // 瞬き: 目を横線にする。
    ctx.strokeStyle = "#141226";
    ctx.lineWidth = 2;
    for (const x of [x1, x2]) {
      ctx.beginPath();
      ctx.moveTo(x - r, y);
      ctx.lineTo(x + r, y);
      ctx.stroke();
    }
    return;
  }
  if (dizzy) {
    // V-1706-12: ぐるぐる目 (本家: シールドブレイク中は目が渦巻きになる。
    // 旧はバツ目だった)。渦巻きは外から内へ 1.5 回転。
    ctx.strokeStyle = "#141226";
    ctx.lineWidth = 1.8;
    for (const x of [x1, x2]) {
      ctx.beginPath();
      for (let k = 0; k <= 16; k++) {
        const a = (k / 16) * Math.PI * 3;
        const rr = r * (0.15 + 0.85 * (k / 16));
        const px = x + Math.cos(a) * rr;
        const py = y + Math.sin(a) * rr;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    return;
  }
  ctx.fillStyle = "#141226";
  circle(ctx, x1, y, r);
  circle(ctx, x2, y, r);
  ctx.fillStyle = "#ffffff";
  circle(ctx, x1 + 1, y - 1, 1);
  circle(ctx, x2 + 1, y - 1, 1);
}

/** 王冠 (3D 風の金色)。頭・投げられたもの・落ちているものの 3 状態で同じ描画を使う。
    x/y は中心、r は半幅。回転させたいときは rot を渡す (投げられた王冠の回転)。 */
function drawCrown(ctx: Ctx, x: number, y: number, r: number, rot = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  const h = r * 0.75;
  // バンド (縦グラデーションで厚みを出す)
  const g = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  g.addColorStop(0, "#ffe98a");
  g.addColorStop(0.45, "#f5c542");
  g.addColorStop(1, "#a67c00");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(-r, -h * 0.2);
  ctx.lineTo(-r, h / 2);
  ctx.lineTo(r, h / 2);
  ctx.lineTo(r, -h * 0.2);
  ctx.closePath();
  ctx.fill();
  // トゲ (3 本。先端は明るく)
  ctx.fillStyle = "#f7d774";
  for (let i = -1; i <= 1; i++) {
    const bx = i * r * 0.62;
    ctx.beginPath();
    ctx.moveTo(bx - r * 0.22, -h * 0.2);
    ctx.lineTo(bx, -h * 1.05);
    ctx.lineTo(bx + r * 0.22, -h * 0.2);
    ctx.closePath();
    ctx.fill();
  }
  // バンドとトゲの境の影 (立体感)
  ctx.fillStyle = "rgba(120,80,0,0.3)";
  ctx.fillRect(-r, -h * 0.2, r * 2, Math.max(1, r * 0.08));
  // 赤い宝石
  ctx.fillStyle = "#c0392b";
  ctx.beginPath();
  ctx.arc(0, h * 0.14, r * 0.16, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ff8a80";
  ctx.beginPath();
  ctx.arc(-r * 0.04, h * 0.1, r * 0.06, 0, Math.PI * 2);
  ctx.fill();
  // 上端のツヤ線
  ctx.strokeStyle = "rgba(255,255,255,0.55)";
  ctx.lineWidth = Math.max(1, r * 0.07);
  ctx.beginPath();
  ctx.moveTo(-r * 0.9, -h * 0.2);
  ctx.lineTo(r * 0.9, -h * 0.2);
  ctx.stroke();
  ctx.restore();
}

/** 砲弾 (3D 風の鉄球。ハイライトと影で丸みを出す。金色のキラキラは付けない)。 */
function drawCannonball(ctx: Ctx, x: number, y: number, r: number) {
  const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
  g.addColorStop(0, "#5a5a66");
  g.addColorStop(0.55, "#26262e");
  g.addColorStop(1, "#0a0a10");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  // ハイライト (左上からの光)
  ctx.fillStyle = "rgba(255,255,255,0.75)";
  ctx.beginPath();
  ctx.ellipse(x - r * 0.38, y - r * 0.42, r * 0.22, r * 0.14, -0.6, 0, Math.PI * 2);
  ctx.fill();
}

/** 地面に落ちている王冠 (本家 Crownerang の落とし物) を描く。 */
function drawCrownItems(ctx: Ctx, m: MatchState) {
  for (const item of m.crownItems) {
    if (item.grounded) {
      ctx.fillStyle = "rgba(0,0,0,0.25)";
      ctx.beginPath();
      ctx.ellipse(item.x, item.y + 6, 16, 4, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    const bob = item.grounded ? 0 : Math.sin(m.time * 5) * 2;
    drawCrown(ctx, item.x, item.y + bob, 13);
  }
}
/** ジャイロのコマ (本家: 銀色の回転コマ。赤い中心とスポーク)。 */
function drawGyro(ctx: Ctx, x: number, y: number, r: number, rot: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.fillStyle = "#c8ccd4";
  ctx.beginPath();
  ctx.ellipse(0, 0, r, r * 0.55, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#6b7280";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-r * 0.8, 0);
  ctx.lineTo(r * 0.8, 0);
  ctx.moveTo(0, -r * 0.45);
  ctx.lineTo(0, r * 0.45);
  ctx.stroke();
  ctx.fillStyle = "#e52521";
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.25, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** 地面に落ちているジャイロ (発射したジャイロが消えたときの落とし物) を描く。 */
function drawGyroItems(ctx: Ctx, m: MatchState) {
  for (const item of m.gyroItems ?? []) {
    if (item.grounded) {
      ctx.fillStyle = "rgba(0,0,0,0.25)";
      ctx.beginPath();
      ctx.ellipse(item.x, item.y + 6, 14, 4, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    const bob = item.grounded ? 0 : Math.sin(m.time * 5) * 2;
    drawGyro(ctx, item.x, item.y + bob, 13, m.time * 14);
  }
}

/** 地面に落ちているリモートボム (L-NEW-2。本家: 投げた爆弾は地面に落ちて誰でも
    拾える投げアイテムになる)。飛び道具の爆弾と同じ見た目 (暗い球体＋黄色い星＋導火線)。 */
function drawBombItems(ctx: Ctx, m: MatchState) {
  for (const item of m.bombItems ?? []) {
    if (item.grounded) {
      ctx.fillStyle = "rgba(0,0,0,0.25)";
      ctx.beginPath();
      ctx.ellipse(item.x, item.y + 6, 14, 4, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    const bob = item.grounded ? 0 : Math.sin(m.time * 5) * 2;
    ctx.fillStyle = "#141226";
    circle(ctx, item.x, item.y + bob, 13);
    ctx.fillStyle = "#ffd60a";
    drawStar(ctx, item.x + 8, item.y + bob - 15, 6, 2.5, 5);
    ctx.strokeStyle = "#8d5524";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(item.x, item.y + bob - 13);
    ctx.lineTo(item.x + 8, item.y + bob - 17);
    ctx.stroke();
  }
}


// ---- スティーブのワールド描画・武器・エリトラ・HUD (両ファイルで同一) ----
// エンジン側の未実装フィールドは cast で読み、無ければ描画をスキップする
// (クラッシュさせない)。座標はすべてステージ座標 (ファイターの x/y と同じ)。
// ブロックは左上座標 + 幅・高さ、トロッコ・TNT・作業台は中心座標とする。
type SteveBlockEnt = { x: number; y: number; w: number; h: number; hp: number; material: string };
type SteveTntEnt = { x: number; y: number; fuseT: number; owner: number };
type SteveCartEnt = { x: number; y: number; vx: number; hp: number; rider: number | null };
type SteveBenchEnt = { x: number; y: number; hp: number };

const STEVE_BLOCK_COLORS: Record<string, { base: string; dark: string; light: string; maxHp: number }> = {
  dirt: { base: "#8a5a2b", dark: "#6b4423", light: "#a67c52", maxHp: 8 },
  wood: { base: "#b08d57", dark: "#8a6a3e", light: "#c9a86f", maxHp: 12 },
  stone: { base: "#8a8a8a", dark: "#6e6e6e", light: "#a8a8a8", maxHp: 16 },
  iron: { base: "#d5d5d5", dark: "#b0b0b0", light: "#f0f0f0", maxHp: 20 },
};

// スティーブの設置物 (作業台・ブロック・TNT・トロッコ)。ファイターより先に描く
// (ブロックの上に立つ・トロッコに乗る見た目にするため)。白フラッシュ禁止。
// 金色の火花や花火エフェクトは本家に無いので使わない (TNT の信管の火花だけは
// 本家にもあるため、オレンジの小さな点滅で描く)。
// クラフトのプレビュー (エンジンの steveCraft と同じ判定・コスト。表示専用)。
// 作れる最高 tier (新規作成) か、同じ tier の修理か、作れないかを返す。
type SteveCraftPreview = { kind: "craft" | "repair"; tier: string; mat: string; cost: number } | null;
function steveCraftPreview(f: MatchState["fighters"][number]): SteveCraftPreview {
  const anyF = f as unknown as {
    steveMats?: Partial<Record<string, number>> | null;
    steveTool?: { tier?: string; durability?: number } | null;
  };
  const mats = anyF.steveMats;
  const tool = anyF.steveTool;
  if (!mats || !tool) return null;
  const tiers = ["wood", "stone", "iron", "gold", "diamond"];
  const create: Record<string, number> = { wood: 2, stone: 1, iron: 4, gold: 4, diamond: 1 };
  const repair: Record<string, number> = { wood: 1, stone: 1, iron: 2, gold: 4, diamond: 1 };
  const cur = tool.tier === "fist" ? -1 : tiers.indexOf(tool.tier ?? "wood");
  for (let t = 4; t >= 0; t--) {
    const tier = tiers[t];
    if (t > cur) {
      if ((mats[tier] ?? 0) >= create[tier]) return { kind: "craft", tier, mat: tier, cost: create[tier] };
    } else if (t === cur && (tool.durability ?? 100) < 100) {
      if ((mats[tier] ?? 0) >= repair[tier]) return { kind: "repair", tier, mat: tier, cost: repair[tier] };
    }
  }
  return null;
}

function drawSteveWorld(ctx: Ctx, m: MatchState) {
  const s = m as unknown as {
    steveBlocks?: SteveBlockEnt[];
    steveTnts?: SteveTntEnt[];
    steveCarts?: SteveCartEnt[];
    steveBench?: SteveBenchEnt | null;
    steveBenchRespawn?: { owner: number; t: number } | null;
  };
  // 作業台 (中心座標。HP 30、本家)。マイクラの作業台 (クラフトテーブル) を描く。
  // エンジンの判定矩形は 54×40 (STEVE_BENCH_W/H) なので、描画も同じ 54×40 の
  // 箱に合わせる (旧: 平たい 56×20 の板で作業台に見えなかった)。天板に 3×3 の
  // クラフト枠、正面に木目とクラフト枠の紋章を入れる。
  const bench = s.steveBench;
  if (bench) {
    ctx.save();
    // 影 (地面)
    ctx.fillStyle = "rgba(0,0,0,0.25)";
    ctx.beginPath();
    ctx.ellipse(bench.x, bench.y + 20, 30, 5, 0, 0, Math.PI * 2);
    ctx.fill();
    // 箱 (外枠・濃い木)。判定矩形 54×40 と同じ大きさ。
    ctx.fillStyle = "#6b4a2a";
    ctx.fillRect(bench.x - 27, bench.y - 20, 54, 40);
    // 正面 (中くらいの木) + 板目の縦線
    ctx.fillStyle = "#a07840";
    ctx.fillRect(bench.x - 25, bench.y - 18, 50, 36);
    ctx.strokeStyle = "#6b4a2a";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(bench.x - 8, bench.y - 18);
    ctx.lineTo(bench.x - 8, bench.y + 18);
    ctx.moveTo(bench.x + 9, bench.y - 18);
    ctx.lineTo(bench.x + 9, bench.y + 18);
    ctx.stroke();
    // 天板 (明るい木) + クラフト枠のグリッド
    ctx.fillStyle = "#c9a86f";
    ctx.fillRect(bench.x - 27, bench.y - 20, 54, 9);
    ctx.strokeStyle = "#6b4a2a";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(bench.x - 9, bench.y - 20);
    ctx.lineTo(bench.x - 9, bench.y - 11);
    ctx.moveTo(bench.x + 9, bench.y - 20);
    ctx.lineTo(bench.x + 9, bench.y - 11);
    ctx.moveTo(bench.x - 27, bench.y - 15);
    ctx.lineTo(bench.x + 27, bench.y - 15);
    ctx.stroke();
    // 正面中央のクラフト枠 (3×3 の紋章)
    ctx.fillStyle = "#e8d5a8";
    ctx.fillRect(bench.x - 9, bench.y - 7, 18, 18);
    ctx.strokeStyle = "#6b4a2a";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bench.x - 9, bench.y - 7, 18, 18);
    ctx.beginPath();
    ctx.moveTo(bench.x - 3, bench.y - 7);
    ctx.lineTo(bench.x - 3, bench.y + 11);
    ctx.moveTo(bench.x + 3, bench.y - 7);
    ctx.lineTo(bench.x + 3, bench.y + 11);
    ctx.moveTo(bench.x - 9, bench.y - 1);
    ctx.lineTo(bench.x + 9, bench.y - 1);
    ctx.moveTo(bench.x - 9, bench.y + 5);
    ctx.lineTo(bench.x + 9, bench.y + 5);
    ctx.stroke();
    // ヒビ (HP が半分以下)
    if (bench.hp < 15) {
      ctx.strokeStyle = "rgba(255,255,255,0.7)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bench.x - 10, bench.y - 12);
      ctx.lineTo(bench.x - 2, bench.y - 2);
      ctx.lineTo(bench.x - 12, bench.y + 4);
      ctx.stroke();
    }
    // HP バー (本家: 作業台 HP 30)。残量で緑→黄→赤。
    const benchHpRatio = Math.max(0, Math.min(1, bench.hp / 30));
    ctx.fillStyle = "rgba(0,0,0,0.6)";
    ctx.fillRect(bench.x - 27, bench.y - 30, 54, 6);
    ctx.fillStyle = benchHpRatio > 0.5 ? "#4ade80" : benchHpRatio > 0.25 ? "#facc15" : "#ef4444";
    ctx.fillRect(bench.x - 26, bench.y - 29, 52 * benchHpRatio, 4);
    // クラフト案内 (本家: 作業台の近くで通常必殺を押すとクラフト)。
    // 近くのスティーブがいれば、作れる道具とコストを絵で出す。
    const craftSteve = m.fighters.find((ff) => {
      if (ff.charId !== "steve") return false;
      const r = { x: bench.x - 27, y: bench.y - 20, w: 54, h: 40 };
      const gapX = Math.max(r.x - (ff.x + ff.w), ff.x - (r.x + r.w), 0);
      const gapY = Math.max(r.y - (ff.y + ff.h), ff.y - (r.y + r.h), 0);
      return gapX <= 40 && gapY <= 40;
    });
    if (craftSteve) {
      const preview = steveCraftPreview(craftSteve);
      const craftAtk = craftSteve.attack as unknown as { steveMode?: string; mineDur?: number; t?: number } | null;
      const crafting = craftAtk?.steveMode === "craft";
      const px = bench.x;
      const py = bench.y - 62;
      ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
      rr(ctx, px - 52, py - 14, 104, 28, 7);
      ctx.font = "900 11px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (crafting) {
        // クラフト進行バー (全体 45F)。
        const dur = craftAtk?.mineDur ?? 0.75;
        const prog = Math.max(0, Math.min(1, (craftAtk?.t ?? 0) / dur));
        ctx.fillStyle = "#ffffff";
        ctx.fillText("クラフト中…", px, py - 4);
        ctx.fillStyle = "rgba(255,255,255,0.25)";
        ctx.fillRect(px - 40, py + 5, 80, 5);
        ctx.fillStyle = "#4ade80";
        ctx.fillRect(px - 40, py + 5, 80 * prog, 5);
      } else if (preview) {
        const label = preview.kind === "repair" ? "修理" : "クラフト";
        const tierLabel: Record<string, string> = { wood: "木", stone: "石", iron: "鉄", gold: "金", diamond: "ダ" };
        ctx.fillStyle = "#ffffff";
        ctx.fillText(`${label}：${tierLabel[preview.tier] ?? preview.tier}`, px, py - 4);
        drawSteveMatIcon(ctx, preview.mat, px - 14, py + 7, 12);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(`×${preview.cost}`, px + 4, py + 7);
      } else {
        ctx.fillStyle = "#fca5a5";
        ctx.fillText("素材が足りない", px, py - 4);
      }
      ctx.textBaseline = "alphabetic";
    }
    ctx.restore();
  }
  // 作業台の復活タイマー (本家: 壊されてから 4 秒後に自動で再出現。素材を消費)。
  const benchRs = s.steveBenchRespawn;
  if (!bench && benchRs) {
    const owner = m.fighters[benchRs.owner];
    if (owner) {
      const ox = owner.x + owner.w / 2;
      const oy = owner.y - 14;
      const label = `作業台 ${Math.max(0, benchRs.t).toFixed(1)}秒`;
      ctx.save();
      ctx.font = "900 11px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const w = ctx.measureText(label).width + 16;
      ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
      rr(ctx, ox - w / 2, oy - 11, w, 22, 6);
      ctx.fillStyle = "#fcd34d";
      ctx.fillText(label, ox, oy);
      ctx.restore();
    }
  }
  // 設置ブロック (左上座標 + 幅・高さ。角ばった立方体)。
  for (const b of s.steveBlocks ?? []) {
    const col = STEVE_BLOCK_COLORS[b.material] ?? STEVE_BLOCK_COLORS.dirt;
    ctx.save();
    ctx.fillStyle = col.base;
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.fillStyle = col.light;
    ctx.fillRect(b.x, b.y, b.w, Math.max(2, b.h * 0.12));
    ctx.fillStyle = col.dark;
    ctx.fillRect(b.x, b.y + b.h - Math.max(2, b.h * 0.12), b.w, Math.max(2, b.h * 0.12));
    ctx.strokeStyle = col.dark;
    ctx.lineWidth = 2;
    ctx.strokeRect(b.x, b.y, b.w, b.h);
    // 角ばった質感 (決定的な位置の斑点。マイクラ風テクスチャの代わり)。
    ctx.fillStyle = col.dark;
    const speck = (i: number) => {
      const sx = b.x + ((i * 37 + Math.floor(b.x) * 7) % Math.max(8, b.w - 10)) + 5;
      const sy = b.y + ((i * 53 + Math.floor(b.y) * 11) % Math.max(8, b.h - 10)) + 5;
      ctx.fillRect(sx, sy, 4, 4);
    };
    speck(0);
    speck(1);
    speck(2);
    // ヒビ (HP が半分以下)
    if (b.hp < col.maxHp / 2) {
      ctx.strokeStyle = "rgba(255,255,255,0.75)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(b.x + b.w * 0.25, b.y + 3);
      ctx.lineTo(b.x + b.w * 0.45, b.y + b.h * 0.5);
      ctx.lineTo(b.x + b.w * 0.3, b.y + b.h - 3);
      ctx.stroke();
    }
    ctx.restore();
  }
  // TNT (中心座標。赤い箱 + 黒帯 +「TNT」+ 信管の火花)。
  for (const tn of s.steveTnts ?? []) {
    ctx.save();
    ctx.fillStyle = "rgba(0,0,0,0.25)";
    ctx.beginPath();
    ctx.ellipse(tn.x, tn.y + 22, 22, 5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#c0392b";
    ctx.fillRect(tn.x - 20, tn.y - 20, 40, 40);
    ctx.fillStyle = "#a93226";
    ctx.fillRect(tn.x - 20, tn.y - 20, 40, 6);
    ctx.fillStyle = "#1a1a1a";
    ctx.fillRect(tn.x - 20, tn.y - 6, 40, 12);
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 13px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("TNT", tn.x, tn.y);
    // 信管 (導火線 + 火花。信管が短いほど速く点滅する)。
    ctx.strokeStyle = "#8d5524";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(tn.x, tn.y - 20);
    ctx.lineTo(tn.x + 6, tn.y - 28);
    ctx.stroke();
    const spark = Math.sin(m.time * (tn.fuseT < 1 ? 40 : 18)) > 0;
    ctx.fillStyle = spark ? "#ff7b00" : "#ffd60a";
    circle(ctx, tn.x + 6, tn.y - 28, spark ? 4 : 2.5);
    // 起爆直前は箱が白く点滅する (警告。本家には無い演出ではなく合図)。
    if (tn.fuseT < 1) {
      ctx.globalAlpha = 0.25 + 0.2 * Math.sin(m.time * 30);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(tn.x - 20, tn.y - 20, 40, 40);
    }
    ctx.restore();
  }
  // トロッコ (中心座標。鉄製の荷台。本家は鉄インゴット製の灰色)。
  for (const c of s.steveCarts ?? []) {
    ctx.save();
    ctx.fillStyle = "rgba(0,0,0,0.25)";
    ctx.beginPath();
    ctx.ellipse(c.x, c.y + 18, 30, 5, 0, 0, Math.PI * 2);
    ctx.fill();
    // 車輪
    ctx.fillStyle = "#222222";
    circle(ctx, c.x - 18, c.y + 14, 5);
    circle(ctx, c.x + 18, c.y + 14, 5);
    // 荷台 (鉄) + 濃い鉄の縁
    ctx.fillStyle = "#9aa0a6";
    ctx.fillRect(c.x - 29, c.y - 14, 58, 26);
    ctx.strokeStyle = "#6b7178";
    ctx.lineWidth = 3;
    ctx.strokeRect(c.x - 29, c.y - 14, 58, 26);
    ctx.strokeStyle = "#5f646b";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(c.x - 10, c.y - 14);
    ctx.lineTo(c.x - 10, c.y + 12);
    ctx.moveTo(c.x + 10, c.y - 14);
    ctx.lineTo(c.x + 10, c.y + 12);
    ctx.stroke();
    ctx.fillStyle = "#d7dce0";
    ctx.fillRect(c.x - 29, c.y - 14, 58, 4);
    // リベット (鉄らしさ)
    ctx.fillStyle = "#6b7178";
    circle(ctx, c.x - 24, c.y - 9, 2);
    circle(ctx, c.x + 24, c.y - 9, 2);
    circle(ctx, c.x - 24, c.y + 7, 2);
    circle(ctx, c.x + 24, c.y + 7, 2);
    // 高速時は後ろに速度線 (白、控えめ)。
    if (Math.abs(c.vx) > 300) {
      ctx.strokeStyle = "rgba(255,255,255,0.4)";
      ctx.lineWidth = 2;
      const dir = c.vx > 0 ? -1 : 1;
      for (let i = 0; i < 2; i++) {
        ctx.beginPath();
        ctx.moveTo(c.x + dir * (34 + i * 4), c.y - 6 + i * 10);
        ctx.lineTo(c.x + dir * (52 + i * 4), c.y - 6 + i * 10);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}

// エリトラの翼 (本家は灰色の滑空翼)。背中から後方へなびかせ、上下速度で傾ける。
// スティーブの素材アイコン (マイクラ風の絵。HUD・採掘ポップ・作業台UIで共通)。
// 本家の素材の見た目: 土=茶色の土、木=木材、石=灰色の石、鉄=銀のインゴット、
// 金=金のインゴット、ダイヤ=水色の宝石、レッドストーン=赤い粉。
function drawSteveMatIcon(ctx: Ctx, mat: string, cx: number, cy: number, s: number): void {
  const h = s / 2;
  ctx.save();
  ctx.translate(cx, cy);
  if (mat === "iron" || mat === "gold") {
    // インゴット (上すぼまりの台形 + ハイライト)。
    ctx.fillStyle = mat === "iron" ? "#c8ccd0" : "#ffd60a";
    ctx.beginPath();
    ctx.moveTo(-h * 0.7, -h);
    ctx.lineTo(h * 0.7, -h);
    ctx.lineTo(h, h);
    ctx.lineTo(-h, h);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = mat === "iron" ? "#6b7178" : "#b8860b";
    ctx.lineWidth = Math.max(1, s * 0.08);
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,0.45)";
    ctx.fillRect(-h * 0.5, -h * 0.7, h, h * 0.25);
  } else if (mat === "diamond") {
    // 宝石 (ひし形 + 白い面)。
    ctx.fillStyle = "#5deee6";
    ctx.beginPath();
    ctx.moveTo(0, -h);
    ctx.lineTo(h, 0);
    ctx.lineTo(0, h);
    ctx.lineTo(-h, 0);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#2aa7a0";
    ctx.lineWidth = Math.max(1, s * 0.08);
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,0.7)";
    ctx.beginPath();
    ctx.moveTo(0, -h);
    ctx.lineTo(h * 0.45, 0);
    ctx.lineTo(0, 0);
    ctx.closePath();
    ctx.fill();
  } else {
    // ブロック系 (土・木・石・レッドストーン): 四角 + 斑点/木目。
    const base = mat === "dirt" ? "#8a5f3c" : mat === "wood" ? "#c9a86f" : mat === "stone" ? "#9a9a9a" : "#a02020";
    const dark = mat === "dirt" ? "#6b4a2a" : mat === "wood" ? "#8b5a2b" : mat === "stone" ? "#6b6b6b" : "#ff2222";
    const light = mat === "dirt" ? "#a07840" : mat === "wood" ? "#e8d5a8" : mat === "stone" ? "#c8c8c8" : "#ff6a5e";
    ctx.fillStyle = base;
    ctx.fillRect(-h, -h, s, s);
    ctx.strokeStyle = dark;
    ctx.lineWidth = Math.max(1, s * 0.08);
    ctx.strokeRect(-h, -h, s, s);
    if (mat === "wood") {
      // 木目 (横線 2 本)。
      ctx.strokeStyle = dark;
      ctx.lineWidth = Math.max(1, s * 0.1);
      ctx.beginPath();
      ctx.moveTo(-h, -h * 0.3);
      ctx.lineTo(h, -h * 0.3);
      ctx.moveTo(-h, h * 0.35);
      ctx.lineTo(h, h * 0.35);
      ctx.stroke();
    } else {
      // 斑点 (決定的な位置)。
      ctx.fillStyle = dark;
      ctx.fillRect(-h * 0.55, -h * 0.5, s * 0.22, s * 0.22);
      ctx.fillRect(h * 0.15, h * 0.1, s * 0.22, s * 0.22);
      ctx.fillStyle = light;
      ctx.fillRect(h * 0.3, -h * 0.55, s * 0.2, s * 0.2);
      ctx.fillRect(-h * 0.45, h * 0.3, s * 0.2, s * 0.2);
    }
  }
  ctx.restore();
}

// スティーブの採掘ポップ (138): エンジンが MatchState.steveMinePops に入れた
// { mat, at } を読んで、スティーブの頭上に素材チップをふわりと出す。
// at はエンジン時間 (m.time, 秒)。エンジン未対応なら何も描かない。
// 素材アイコン + 素材名のチップ (本家の素材の絵)。
const STEVE_MAT_LABEL: Record<string, string> = { dirt: "土", wood: "木", stone: "石", iron: "鉄", gold: "金", diamond: "ダイヤ", redstone: "赤" };
const STEVE_MAT_COLOR: Record<string, string> = { dirt: "#c89b6a", wood: "#d8b58a", stone: "#d5dae0", iron: "#ffffff", gold: "#ffd60a", diamond: "#5cf2e0", redstone: "#ff6a5e" };
function drawSteveMinePops(ctx: Ctx, m: MatchState): void {
  const pops = (m as unknown as { steveMinePops?: Array<{ mat: string; at: number }> }).steveMinePops;
  if (!pops || pops.length === 0) return;
  const steve = m.fighters.find((f) => f.charId === "steve");
  if (!steve) return;
  const cx = steve.x + steve.w / 2;
  const headY = steve.y - 10;
  for (const p of pops) {
    const age = (m.frame - p.at) / 120; // at はエンジンの frame (120Hz)。m.time は秒なので使わない。
    if (age < 0 || age > 0.5) continue;
    const rise = age * 100; // 0.5秒で約50px上に流れる
    const alpha = 1 - age / 0.5;
    const label = STEVE_MAT_LABEL[p.mat] ?? p.mat;
    const color = STEVE_MAT_COLOR[p.mat] ?? "#ffffff";
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = "900 22px system-ui, sans-serif";
    const iconS = 18;
    const w = ctx.measureText(label).width + iconS + 30;
    const x = cx - w / 2;
    const y = headY - rise;
    ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
    rr(ctx, x, y - 26, w, 30, 8);
    drawSteveMatIcon(ctx, p.mat, x + 12 + iconS / 2, y - 11, iconS);
    ctx.fillStyle = color;
    ctx.textAlign = "left";
    ctx.fillText(label, x + 12 + iconS + 6, y - 4);
    ctx.restore();
  }
}

function drawSteveElytraWings(ctx: Ctx, cx: number, cy: number, facing: 1 | -1, vx: number, vy: number, t: number, u: number) {
  const lift = Math.max(-0.45, Math.min(0.45, vy / 1500));
  const flap = Math.sin(t * 8) * 1.5 * u;
  ctx.save();
  ctx.translate(cx, cy - 10 * u);
  ctx.scale(facing, 1);
  ctx.rotate(-lift * 0.35);
  // 主翼 (背中から後方へ大きく広がる。先細り)。
  ctx.fillStyle = "#9aa0a6";
  ctx.strokeStyle = "#6b7178";
  ctx.lineWidth = 1.5 * u;
  ctx.beginPath();
  ctx.moveTo(-4 * u, -4 * u);
  ctx.quadraticCurveTo(-26 * u, -16 * u - flap, -42 * u, -10 * u - flap);
  ctx.quadraticCurveTo(-30 * u, -2 * u, -4 * u, 4 * u);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // 下の副翼 (折りたたみ部分)。
  ctx.fillStyle = "#878d93";
  ctx.beginPath();
  ctx.moveTo(-4 * u, 2 * u);
  ctx.quadraticCurveTo(-20 * u, 2 * u + flap * 0.5, -32 * u, 8 * u + flap * 0.5);
  ctx.quadraticCurveTo(-18 * u, 10 * u, -4 * u, 8 * u);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

// スティーブの武器の種類 (仕様書 §5 の使い分け + ダッシュ・スマッシュ・必殺)。
// 弱/横強/空N/横スマ=剣、空前/空後/ダッシュ/上スマ/採掘=ツルハシ、
// 上強/空上=斧、空下/下必殺=金床、下強=火打石の炎、下スマ=溶岩バケツ。
type SteveWeaponClass = "sword" | "pickaxe" | "axe" | "anvil" | "flint" | "bucket";

function steveWeaponClass(kind: string): SteveWeaponClass | null {
  switch (kind) {
    case "jab": case "ftilt": case "nair": case "fsmash": return "sword";
    case "fair": case "bair": case "dash": case "usmash": case "neutralB": return "pickaxe";
    case "utilt": case "uair": return "axe";
    case "dair": case "downB": return "anvil";
    case "dtilt": return "flint";
    case "dsmash": return "bucket";
    default: return null;
  }
}

// ツールの色 (本家の見た目: 木=茶、石=灰、鉄=銀、金=金、ダイヤ=水色)。
const STEVE_TOOL_COLORS: Record<string, { head: string; handle: string }> = {
  wood: { head: "#c98f4e", handle: "#8b5a2b" },
  stone: { head: "#9a9a9a", handle: "#6b4a2a" },
  iron: { head: "#e8e8e8", handle: "#7a6a55" },
  gold: { head: "#ffd60a", handle: "#8b5a2b" },
  diamond: { head: "#5deee6", handle: "#7a5a3a" },
};

function steveToolTier(f: MatchState["fighters"][number]): string {
  const tool = (f as unknown as { steveTool?: { tier?: string } | null }).steveTool;
  return tool?.tier ?? "wood"; // 開始時は木のツール (本家 §0)。未実装時のフォールバック。
}

// 振りの角度 (刃を上にした状態を 0、前方・下方への回転を正とする)。
// ため→振り→後隙の 3 相で開始角→振り抜き角→構え角へ補間する。
function steveSwingAngle(kind: string, at: number, startup: number, active: number, recovery: number): number {
  const total = startup + active + recovery;
  if (total <= 0) return -0.6;
  const ease = (p: number) => { const q = Math.max(0, Math.min(1, p)); return q * q * (3 - 2 * q); };
  const lerp = (a: number, b: number, p: number) => a + (b - a) * ease(p);
  const cls = steveWeaponClass(kind);
  const range: Record<string, [number, number, number]> = {
    sword: [-1.5, 1.0, -0.6],
    pickaxe: [-2.3, 1.3, -0.6],
    axe: [1.0, -2.1, -0.6],
    bucket: [-1.2, 0.8, -0.6],
  };
  const r = range[cls ?? "sword"] ?? [-1.5, 1.0, -0.6];
  if (at < startup) return lerp(r[0], -0.3, at / Math.max(0.001, startup));
  if (at < startup + active) return lerp(-0.3, r[1], (at - startup) / Math.max(0.001, active));
  return lerp(r[1], r[2], (at - startup - active) / Math.max(0.001, recovery));
}

// スティーブの武器。攻撃中だけ手に描く (待機中は本家でも手ぶら)。
// drawCharacter の外側で描くため、レンダー画像でもベクターでも武器が見える。
function drawSteveWeapon(
  ctx: Ctx, f: MatchState["fighters"][number], anim: FighterAnim,
  cx: number, cy: number, facing: 1 | -1, t: number,
) {
  if (f.charId !== "steve" || !f.attack) return;
  const kind = f.attack.kind;
  const cls = steveWeaponClass(kind);
  if (!cls) return;
  if (steveToolTier(f) === "fist") return; // ツール破損時は素手 (本家 §7)。
  const def = attackDefOf(f, kind);
  const u = f.h / 66;
  // 手の位置 (ベクター体の攻撃腕と同じ式)。
  const handX = (14 + anim.armReach * 16) * u;
  const handY = (-4 - anim.armUp * 10) * u;
  const tool = STEVE_TOOL_COLORS[steveToolTier(f)] ?? STEVE_TOOL_COLORS.wood;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(facing, 1);
  if (cls === "anvil") {
    // 金床: 手の下に置く (空下は金床に乗って落下する)。
    ctx.translate(handX * 0.6, handY + 16 * u);
    ctx.fillStyle = "#3a3a3a";
    ctx.fillRect(-14 * u, -8 * u, 28 * u, 16 * u);
    ctx.fillStyle = "#565656";
    ctx.fillRect(-14 * u, -8 * u, 28 * u, 4 * u);
    ctx.fillStyle = "#2a2a2a";
    ctx.fillRect(-10 * u, 8 * u, 5 * u, 4 * u);
    ctx.fillRect(5 * u, 8 * u, 5 * u, 4 * u);
    ctx.restore();
    return;
  }
  if (cls === "flint") {
    // 火打石の炎: 前方の地面に炎を出す (多段ヒット中のみ。金色の火花は使わない)。
    const inActive = f.attack.t >= def.startup && f.attack.t <= def.startup + def.active;
    if (!inActive) { ctx.restore(); return; }
    const fx = (34 + Math.sin(t * 20) * 2) * u;
    const fy = 26 * u;
    for (let i = 0; i < 3; i++) {
      const wob = Math.sin(t * 24 + i * 2.1) * 3 * u;
      ctx.fillStyle = i === 0 ? "#ff7b00" : i === 1 ? "#ff9d2e" : "#ffd60a";
      ctx.beginPath();
      ctx.ellipse(fx + i * 9 * u + wob, fy - (4 + i * 2) * u, (7 - i * 1.5) * u, (12 - i * 2.5) * u, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    return;
  }
  // 上スマ: 頭上にマグマブロックを置き、ツルハシで砕く (本家 §5)。
  // ため中からブロックが出て、判定中に砕ける。
  if (kind === "usmash") {
    const inWindup = f.attack.t < def.startup;
    const inActive = f.attack.t >= def.startup && f.attack.t <= def.startup + def.active;
    if (inWindup || inActive) {
      const bx = handX * 0.5;
      const by = -f.h * 0.5 - 16 * u;
      const bs = 26 * u;
      const crack = inActive ? Math.min(1, (f.attack.t - def.startup) / Math.max(0.001, def.active)) : 0;
      ctx.fillStyle = "#5c1f10";
      ctx.fillRect(bx - bs / 2, by - bs / 2, bs, bs);
      ctx.fillStyle = "#7a2d1a";
      ctx.fillRect(bx - bs / 2, by - bs / 2, bs, bs * 0.4);
      // マグマの亀裂 (オレンジの光)。
      ctx.strokeStyle = "#ff7b00";
      ctx.lineWidth = 2 * u;
      ctx.beginPath();
      ctx.moveTo(bx - bs * 0.3, by - bs * 0.3);
      ctx.lineTo(bx, by);
      ctx.lineTo(bx - bs * 0.2, by + bs * 0.3);
      ctx.moveTo(bx + bs * 0.3, by - bs * 0.2);
      ctx.lineTo(bx + bs * 0.1, by + bs * 0.1);
      ctx.stroke();
      // 砕ける瞬間は破片を飛ばす。
      if (inActive && crack > 0.3) {
        ctx.fillStyle = "#7a2d1a";
        for (let i = 0; i < 4; i++) {
          const a = -0.5 - i * 0.7 + crack * 0.5;
          const d = crack * 22 * u;
          ctx.fillRect(bx + Math.cos(a) * d - 3 * u, by + Math.sin(a) * d - 3 * u, 6 * u, 6 * u);
        }
      }
    }
  }
  // 下スマ: 左右両側に溶岩を流す (本家 §5)。判定中から後隙にかけて地面に広がる。
  if (kind === "dsmash") {
    const inActive = f.attack.t >= def.startup && f.attack.t <= def.startup + def.active;
    const inRecovery = f.attack.t > def.startup + def.active;
    if (inActive || inRecovery) {
      const prog = inActive ? (f.attack.t - def.startup) / Math.max(0.001, def.active) : 1;
      const groundY = f.h * 0.5 - 2 * u;
      for (const dir of [1, -1]) {
        const len = (20 + prog * 46) * u;
        ctx.fillStyle = "#ff7b00";
        ctx.beginPath();
        ctx.ellipse((dir * len) / 2, groundY, len / 2, 5 * u, 0, 0, Math.PI * 2);
        ctx.fill();
        // 泡 (決定的な位置でゆらぐ)。
        ctx.fillStyle = "#ffd60a";
        ctx.beginPath();
        ctx.arc(dir * len * 0.35, groundY - 2 * u + Math.sin(t * 12 + dir) * 1.5 * u, 2.5 * u, 0, Math.PI * 2);
        ctx.arc(dir * len * 0.7, groundY - 1 * u + Math.cos(t * 10) * 1.5 * u, 2 * u, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  // 剣・ツルハシ・斧・溶岩バケツ: 手を支点に振る。
  const angle = steveSwingAngle(kind, f.attack.t, def.startup, def.active, def.recovery);
  ctx.translate(handX, handY);
  ctx.rotate(angle);
  if (cls === "sword") {
    // 剣 (刃・鍔・柄)。刃先 -39 は本家の剣長 13u から (CHAR_SIZES_GRABS §4-1:
    // 横スマ最遠端 19.1u − 手の伸び約6u)。画面スケール 4.4px/u (リンクの剣
    // 12u→52.8px と同じ) で 13.1u → 57.6px → 刃 35 (刃先 -39)。
    ctx.fillStyle = tool.head;
    ctx.fillRect(-2 * u, -39 * u, 4 * u, 35 * u);
    ctx.fillStyle = tool.handle;
    ctx.fillRect(-6 * u, -4 * u, 12 * u, 4 * u);
    ctx.fillRect(-1.5 * u, 0, 3 * u, 8 * u);
    // 振りの残像 (本家の掃討攻撃の白い軌跡。判定中の横スマのみ)。
    if (kind === "fsmash" && f.attack.t >= def.startup && f.attack.t <= def.startup + def.active) {
      for (const [da, al] of [[-0.55, 0.18], [-1.1, 0.09]] as const) {
        ctx.save();
        ctx.rotate(da);
        ctx.globalAlpha = al;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(-2 * u, -39 * u, 4 * u, 35 * u);
        ctx.restore();
      }
    }
  } else if (cls === "pickaxe") {
    // ツルハシ (柄 + 両端に爪のある頭)。長さは本家判定から (CHAR_SIZES_GRABS §4-2):
    // 後空 9.8u が前空 9.0u より長い。画面スケール 4.4px/u (リンクの剣 12u→52.8px
    // と同じ) で後空 29 / 前空 26 (前空は現行 26 と同じ)。
    const pickLen = kind === "bair" ? 29 : 26;
    ctx.fillStyle = tool.handle;
    ctx.fillRect(-1.5 * u, -(pickLen - 2) * u, 3 * u, pickLen * u);
    ctx.fillStyle = tool.head;
    ctx.fillRect(-pickLen / 2 * u, -(pickLen + 2) * u, pickLen * u, 4 * u);
    ctx.fillRect(-pickLen / 2 * u, -(pickLen + 2) * u, 4 * u, 8 * u);
    ctx.fillRect((pickLen / 2 - 4) * u, -(pickLen + 2) * u, 4 * u, 8 * u);
  } else if (cls === "axe") {
    // 斧 (柄 + くさび形の刃)
    ctx.fillStyle = tool.handle;
    ctx.fillRect(-1.5 * u, -26 * u, 3 * u, 28 * u);
    ctx.fillStyle = tool.head;
    ctx.beginPath();
    ctx.moveTo(0, -30 * u);
    ctx.lineTo(12 * u, -20 * u);
    ctx.lineTo(12 * u, -12 * u);
    ctx.lineTo(0, -14 * u);
    ctx.closePath();
    ctx.fill();
  } else {
    // 溶岩バケツ (灰色のバケツ + オレンジの溶岩。振り抜き中に前に垂れる)。
    ctx.fillStyle = "#8a8a8a";
    ctx.fillRect(-8 * u, -14 * u, 16 * u, 14 * u);
    ctx.fillStyle = "#ff7b00";
    ctx.fillRect(-8 * u, -14 * u, 16 * u, 4 * u);
    if (f.attack.t >= def.startup && f.attack.t <= def.startup + def.active) {
      ctx.fillStyle = "#ff7b00";
      ctx.beginPath();
      ctx.ellipse(10 * u, -2 * u, 4 * u, 8 * u, 0.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}
// ---- 攻撃ポーズのオーバーレイ (トレース実装用。両ファイルで同一) ----
// 公式レンダー画像は 1 ポーズの静止画のため、攻撃中の腕・足・武器は
// drawCharacter では動かない。レンダー表示のときだけ、ポーズの値から
// 決まる位置に拳・足・剣を drawCharacter の外側で描く。ベクター表示では
// 腕・足・剣が drawCharacter 内で描かれているため描かない。
// スティーブの武器は drawSteveWeapon が別系統で担当するためここでは描かない。
// 白フラッシュ・花火・金色の火花は使わない (剣の軌跡は薄い残像の剣で表す)。
type SwordArc = {
  /** 振りかぶりの剣の角度 (ラジアン。0=前方水平、-π/2=真上、+π/2=真下) */
  windup: number;
  /** 振り抜きの剣の角度 */
  active: number;
  /** 剣の長さ (キャラ座標) */
  len: number;
  /** 円を描く回転斬り (リンクの前空中・上必殺) のとき true */
  spin?: boolean;
};
// 剣を持つ技の軌跡 (SMASH_POSES_2026-11-15.md の記述から)。角度は右向き基準。
// 剣の長さ (len) は本家の刃長から (CHAR_SIZES_GRABS §4-1): リンクの剣 12u→30。
// ガノンの大剣 19.0u は画面スケール 4.4px/u (リンクの剣 12u→52.8px と同じ) で
// 83.6px → len 39。カービィのカッターは長さ未確認のため現行維持。
const SWORD_ARCS: Record<string, Record<string, SwordArc>> = {
  fsmash: {
    link: { windup: -2.4, active: 0.9, len: 30 },
    ganondorf: { windup: -2.6, active: 1, len: 39 },
    // マルス: 右上→左下の縦弧。リンクの横スマと同型 (近似値（未確認）)。
    marth: { windup: -0.8, active: 2.4, len: 30 },
  },
  usmash: {
    link: { windup: -2, active: -1.57, len: 30 },
    ganondorf: { windup: 0.5, active: -2.6, len: 39 },
    // マルス: 下→上のすくい上げ (近似値（未確認）)。
    marth: { windup: 0.9, active: -1.57, len: 30 },
  },
  fair: {
    link: { windup: -1, active: 0, len: 30, spin: true },
    // マルス: 上から下への縦斬り (SmashWiki SSB4技表 "Does a forward vertical slash (up to down)"。近似値（未確認）)。
    marth: { windup: -1, active: 0.9, len: 30 },
  },
  uair: {
    link: { windup: -0.8, active: -1.57, len: 30 },
    // マルス: 前→後ろへの上向き斬り (同 "A forward to back upward sword slash"。近似値（未確認）)。
    marth: { windup: 0.9, active: -1.57, len: 30 },
  },
  dair: {
    link: { windup: -0.8, active: 1.57, len: 30 },
    // マルス: 後ろ→上→前→真下の約270°弧。-3.14 は π (後方) と等価で、
    // lerp が頭上を通る (近似値（未確認）)。剣長はリンクと同じ 30。
    marth: { windup: -3.14, active: 1.57, len: 30 },
  },
  // V-2706-NEW33: 空N・空後を追加。リンクの空N・空後は Ultimate では蹴り技
  // (Smashpedia Link SSBU技表: Neutral Aerial "Link Kick" / Back Aerial "Double Kick")
  // のため剣軌跡の対象外で、ここには入れない。
  nair: {
    // マルス: 前への横斬り→360°回転斬り (SmashWiki SSB4技表 "Two horizontal slashes
    // around himself via an inward slash followed into a full 360 outward spin")。
    marth: { windup: -1, active: 0, len: 30, spin: true },
  },
  bair: {
    // マルス: 後方で下→上への斬り (同 "Slashes his sword from bottom to top behind him")。
    // 角度の折り返しを lerp で表せないため後方 (π) までの短い弧で近似 (近似値（未確認）)。
    marth: { windup: 2.4, active: 3.14, len: 30 },
  },
  jab: {
    link: { windup: -2, active: 0.6, len: 30 },
    // マルス: 前への2連斬り (同 "Does two slashes in front of himself"。近似値（未確認）)。
    marth: { windup: -0.8, active: 0.6, len: 30 },
  },
  upB: {
    link: { windup: 0, active: 0, len: 30, spin: true },
    kirby: { windup: -0.8, active: -1.57, len: 26 },
    // マルス: ドルフィンスラッシュ。上への上昇斬り (剣技。上Bは回転斬りではないため spin なし。近似値（未確認）)。
    marth: { windup: 0.8, active: -1.57, len: 30 },
  },
  sideB: {
    // マルス: ダンシングブレイド。横への一閃 (分岐で軌跡の色が変わる。MR-9)。
    marth: { windup: -1.2, active: 0.6, len: 30 },
  },
  dsmash: {
    link: { windup: -0.5, active: 0.4, len: 30 },
    ganondorf: { windup: -0.3, active: 3.14, len: 39 },
  },
};

// 回転する技で腕・足を円運動させる技 (体ごと回るトルネード・ラリアット・宙返り)。
const SPIN_LIMB_MOVES: Record<string, Set<string>> = {
  mario: new Set(["dair"]),
  kirby: new Set(["nair"]),
  donkeyKong: new Set(["nair"]),
};

// 靴の色 (キャラ別。おおむね本家の色)。
const OVERLAY_SHOE_COLORS: Record<string, string> = {
  mario: "#5b3a1a", link: "#6b4a2a", pikachu: "#f2c200", kirby: "#ff9ebb",
  donkeyKong: "#8a6a3a", fox: "#8a6a3a", krool: "#7a4a2a", steve: "#4a4a4a",
  kazuya: "#3a2a1a", bowser: "#c98a3a", ganondorf: "#5a4632",
  // 新キャラ 4 人 (drawCharacter の靴・足の色に合わせる)。
  falcon: "#1a2460", samus: "#4a4a52", yoshi: "#ff6b35", marth: "#1a3a66",
};

/** 剣を手の位置から指定の角度に描く (刃・鍔・柄)。 */
function drawOverlaySword(ctx: Ctx, handX: number, handY: number, angle: number, len: number, u: number, alpha: number, bladeColor = "#dfe6f3"): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(handX, handY);
  ctx.rotate(angle);
  ctx.strokeStyle = bladeColor;
  ctx.lineWidth = 4.5 * u;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(len * u, 0);
  ctx.stroke();
  ctx.fillStyle = "#ffd60a";
  ctx.fillRect(-2 * u, -3 * u, 5 * u, 6 * u);
  ctx.fillStyle = "#6b4a2a";
  ctx.fillRect(-8 * u, -2 * u, 7 * u, 4 * u);
  ctx.restore();
}

/** 剣の角度を攻撃の進行から決める (振りかぶり→振り抜き→戻り)。 */
function swordAngleFor(arc: SwordArc, kind: string, t: number, startup: number, active: number, recovery: number): number {
  const lerp = (a: number, b: number, p: number) => a + (b - a) * Math.min(1, Math.max(0, p));
  if (t < startup) return lerp(-0.3, arc.windup, t / Math.max(0.001, startup));
  if (t < startup + active) {
    const p = (t - startup) / Math.max(0.001, active);
    if (arc.spin) {
      // 回転斬り: 前空中は 1 回転、上必殺は 2 回転。
      return p * (kind === "upB" ? 2 : 1) * Math.PI * 2;
    }
    return lerp(arc.windup, arc.active, p);
  }
  const p = (t - startup - active) / Math.max(0.001, recovery);
  return lerp(arc.active, -0.3, p);
}

/** 攻撃ポーズのオーバーレイ: レンダー表示のときだけ腕・足・武器を描く。 */
// オーバーレイの腕・足の描画 (drawAttackOverlay と drawStateOverlay で共有)。
// 攻撃時はしきい値をゆったりめに取る (腕 0.05 / 足: 前 X2.5・上げ 1.5・下げ -1)。
// ATTACK_POSES 218 エントリは旧しきい値 (腕 0.5 / 足: 前 X10・上げ 8・下げ -4) では
// 42 が何も描かず、「攻撃しているのに腕・足が出ない」状態だった (FEEL_COMPLAINTS §2)。
// 新しきい値では 218 すべてが active 相で 1 本は描かれる (しきい値を下げたため、
// 旧しきい値でのプローブ確認はそのまま成り立つ)。
// 待機・中立では描かない: 写真に手足が既にあるため、安静位置に重ねると
// 余分な手足が生えて見える。しきい値を超えた変位があるときだけ描く
// (攻撃の振り・崖つかまりの腕上げ・起き上がりなど)。
function drawOverlayLimbs(ctx: Ctx, f: MatchState["fighters"][number], anim: FighterAnim, u: number): void {
  const ch = getCharacter(f.charId);
  const c = ch.colors;
  // 腕・足: 回転する技は円運動、それ以外はポーズの値の位置。
  const fistColor = f.charId === "krool" ? "#c0392b" : c.skin;
  const shoeColor = OVERLAY_SHOE_COLORS[f.charId] ?? "#3a2a1a";
  const legColor = f.charId === "mario" ? c.accent : c.main;
  // 回転攻撃 (下空中など): 手足を回転中の位置に一時描く (仕様書 §1.2)。
  let spinAngle = -1;
  if (f.attack) {
    const kind = f.attack.kind;
    const def = attackDefOf(f, kind);
    const at = f.attack.t;
    const phase: "windup" | "active" | "recovery" =
      at < def.startup ? "windup" : at < def.startup + def.active ? "active" : "recovery";
    if (SPIN_LIMB_MOVES[f.charId]?.has(kind) && phase === "active") {
      spinAngle = ((at - def.startup) / Math.max(0.001, def.active)) * Math.PI * 4;
    }
  }
  if (spinAngle >= 0) {
    // 回転中: 拳と足が体の周りを 2 回転する (トルネード・ラリアット・宙返り)。
    const a0 = spinAngle;
    for (let i = 0; i < 2; i++) {
      const a = a0 + i * Math.PI;
      ctx.fillStyle = fistColor;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * 24 * u, (-4 + Math.sin(a) * 10) * u, 5.5 * u, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = shoeColor;
      rr(ctx, Math.cos(a + Math.PI / 2) * 22 * u - 6 * u, (24 + Math.sin(a + Math.PI / 2) * 6) * u - 4 * u, 13 * u, 8 * u, 3 * u);
    }
  } else {
    // 前腕: 肩から拳への腕 + 拳 (前に伸ばした・上げた・下げたとき)。
    // 腕を下ろすポーズ (armUp < 0: ストーン・下スマッシュなど) でも拳を見せる。
    // 変位があるときだけ描く (待機・中立の安静値は描かない)。
    if (anim.armReach > 0.05 || anim.armUp > 0.1 || anim.armUp < -0.1) {
      ctx.strokeStyle = c.main;
      ctx.lineWidth = 7 * u;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(14 * u, -2 * u);
      ctx.lineTo((16 + anim.armReach * 16) * u, (-2 - anim.armUp * 12) * u);
      ctx.stroke();
      ctx.fillStyle = fistColor;
      ctx.beginPath();
      ctx.arc((18 + anim.armReach * 16) * u, (-3 - anim.armUp * 12) * u, 6 * u, 0, Math.PI * 2);
      ctx.fill();
    }
    // 後ろ腕: 肩から拳への腕 + 拳。armBackReach は + が前、- が後ろ。
    // 後ろ腕を上げるポーズ (ヨッシーの上空中など) でも拳を見せる。
    if (Math.abs(anim.armBackReach) > 0.05 || anim.armBackUp > 0.15 || anim.armBackUp < -0.15) {
      const bx = (-16 + anim.armBackReach * 20) * u;
      const by = (-3 - anim.armBackUp * 12) * u;
      ctx.strokeStyle = c.main;
      ctx.lineWidth = 7 * u;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-14 * u, -2 * u);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.fillStyle = fistColor;
      ctx.beginPath();
      ctx.arc(bx, by, 5.5 * u, 0, Math.PI * 2);
      ctx.fill();
    }
    // 前足: 腰から靴への脚 + 靴 (前に出た・持ち上げた・下へ伸ばしたとき)。
    // 変位があるときだけ描く (待機・中立の安静値は描かない)。
    if (anim.legFwdX > 2.5 || anim.legFwdLift > 1.5 || anim.legFwdLift < -1) {
      const sx = (3 + anim.legFwdX) * u;
      const sy = (24 - anim.legFwdLift) * u;
      ctx.strokeStyle = legColor;
      ctx.lineWidth = 9 * u;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(5 * u, 18 * u);
      ctx.lineTo((sx + 6 * u), (sy + 4 * u));
      ctx.stroke();
      ctx.fillStyle = shoeColor;
      rr(ctx, sx, sy, 13 * u, 8 * u, 3 * u);
    }
    // 後ろ足: 腰から靴への脚 + 靴。
    if (anim.legBackX < -2.5 || anim.legBackLift > 1.5 || anim.legBackLift < -1) {
      const sx = (-16 + anim.legBackX) * u;
      const sy = (24 - anim.legBackLift) * u;
      ctx.strokeStyle = legColor;
      ctx.lineWidth = 9 * u;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-5 * u, 18 * u);
      ctx.lineTo((sx + 6 * u), (sy + 4 * u));
      ctx.stroke();
      ctx.fillStyle = shoeColor;
      rr(ctx, sx, sy, 13 * u, 8 * u, 3 * u);
    }
  }
}

function drawAttackOverlay(
  ctx: Ctx, f: MatchState["fighters"][number], anim: FighterAnim,
  cx: number, cy: number, facing: 1 | -1, t: number,
): void {
  if (!f.attack || f.charId === "steve") return;
  // V-OVL1: 剣の残像 (軌跡) だけ描く。196K でオーバーレイ全体を止めたが、
  // 本家は攻撃中に白い軌跡が残る。腕・足・剣本体・プロペラ・羽はベクターが
  // 既に描いているため描かない。軌跡は active 相の間だけ。
  const kind0 = f.attack.kind;
  const def0 = attackDefOf(f, kind0);
  const at0 = f.attack.t;
  if (at0 < def0.startup || at0 >= def0.startup + def0.active) return;
  const arc0 = SWORD_ARCS[kind0]?.[f.charId];
  if (!arc0) return;
  const u0 = f.h / 66;
  const branchColor0 = kind0 === "sideB" && f.charId === "marth"
    ? f.danceBranch === "up" ? "#35a7ff" : f.danceBranch === "down" ? "#2fd35f" : "#ff3b30"
    : undefined;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(facing, 1);
  // 体ごと回転する技はオーバーレイも体と一緒に回す (§34・§35 と同じ式)。
  if (Math.abs(anim.lean + anim.tumble) > 0.05) ctx.rotate(anim.lean + anim.tumble);
  const handX0 = (14 + anim.armReach * 16) * u0;
  const handY0 = (-4 - anim.armUp * 10) * u0;
  const angle0 = swordAngleFor(arc0, kind0, at0, def0.startup, def0.active, def0.recovery);
  // 軌跡: 少し前の角度に薄く剣を描く (残像)。白い刃 (#dfe6f3)。
  drawOverlaySword(ctx, handX0, handY0, angle0 - 1.4, arc0.len, u0, 0.18, branchColor0);
  drawOverlaySword(ctx, handX0, handY0, angle0 - 0.7, arc0.len, u0, 0.35, branchColor0);
  ctx.restore();
  return;
  const kind = f.attack.kind;
  const def = attackDefOf(f, kind);
  const at = f.attack.t;
  const phase: "windup" | "active" | "recovery" =
    at < def.startup ? "windup" : at < def.startup + def.active ? "active" : "recovery";
  const activeFrac = phase === "active"
    ? (at - def.startup) / Math.max(0.001, def.active) : 0;
  // 体ごと回転する技 (DK・クッパの上B、クッパの空中N) は体ごと回っているため
  // オーバーレイの腕・足を付けない (回転と合わず二重に描けるため)。
  const spinning =
    (kind === "upB" && (f.charId === "donkeyKong" || f.charId === "bowser")) ||
    (kind === "nair" && f.charId === "bowser");
  if (spinning) return;
  const u = f.h / 66;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(facing, 1);
  // 体ごと回転する技 (タンブルが大きい空後など) は、オーバーレイの手・足・剣も
  // 体と一緒に回す。回さないと回転したレンダー画像から手足が浮いて見える (§34)。
  // drawCharacter は lean + tumble で回転させるため、オーバーレイも同じ量だけ
  // 回す (tumble だけだと lean の大きい技が約 lean 分だけ回転不足になる。§35)。
  // 回転しない技は従来通り。DK・クッパ上Bとクッパ空Nは上で早期 return 済み。
  if (Math.abs(anim.lean + anim.tumble) > 0.05) ctx.rotate(anim.lean + anim.tumble);
  // 手の位置 (ベクター体の攻撃腕と同じ式)。
  const handX = (14 + anim.armReach * 16) * u;
  const handY = (-4 - anim.armUp * 10) * u;

  // --- 剣の軌跡 (リンク・ガノンドロフ・カービィのカッター) ---
  const arc = SWORD_ARCS[kind]?.[f.charId];
  // ダンシングブレイドは分岐で軌跡の色が変わる (本家: 無入力=赤、上=青、下=緑)。
  const branchColor = kind === "sideB" && f.charId === "marth"
    ? f.danceBranch === "up" ? "#35a7ff" : f.danceBranch === "down" ? "#2fd35f" : "#ff3b30"
    : undefined;
  if (arc) {
    let angle = swordAngleFor(arc, kind, at, def.startup, def.active, def.recovery);
    // 2 段目の斬り (active 後半): リンク横スマッシュは水平の薙ぎ、下スマッシュは後方斬り。
    if (kind === "fsmash" && f.charId === "link" && phase === "active" && activeFrac > 0.5) angle = 0.15;
    if (kind === "dsmash" && f.charId === "link" && phase === "active" && activeFrac > 0.5) angle = Math.PI - 0.3;
    if (phase === "active") {
      // 軌跡: 少し前の角度にも薄く剣を描く (残像。ダンシングブレイドは分岐色)。
      drawOverlaySword(ctx, handX, handY, angle - 1.4, arc.len, u, 0.18, branchColor);
      drawOverlaySword(ctx, handX, handY, angle - 0.7, arc.len, u, 0.35, branchColor);
    }
    drawOverlaySword(ctx, handX, handY, angle, arc.len, u, 1);
  }

  // --- クルールのプロペラパック (上必殺) ---
  if (f.charId === "krool" && kind === "upB") {
    ctx.fillStyle = "#2f9e44";
    rr(ctx, -24 * u, -14 * u, 12 * u, 18 * u, 3 * u);
    ctx.strokeStyle = "#c8c8c8";
    ctx.lineWidth = 3 * u;
    ctx.beginPath();
    ctx.moveTo(0, -30 * u);
    ctx.lineTo(0, -40 * u);
    ctx.stroke();
    ctx.save();
    ctx.translate(0, -42 * u);
    ctx.rotate(t * 42);
    ctx.beginPath();
    ctx.moveTo(-16 * u, 0);
    ctx.lineTo(16 * u, 0);
    ctx.stroke();
    ctx.restore();
  }

  // --- カズヤのデビルウィング (上必殺。背中から上方・外側へ広がる翼) ---
  if (f.charId === "kazuya" && kind === "upB") {
    ctx.fillStyle = "#4a2a6e";
    ctx.beginPath();
    ctx.moveTo(-8 * u, -16 * u);
    ctx.lineTo(-32 * u, -38 * u);
    ctx.lineTo(-20 * u, -12 * u);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-10 * u, -14 * u);
    ctx.lineTo(-26 * u, -30 * u);
    ctx.lineTo(-14 * u, -8 * u);
    ctx.closePath();
    ctx.fill();
  }

  drawOverlayLimbs(ctx, f, anim, u);
  ctx.restore();
}

// ---- 状態別オーバーレイ (攻撃以外の状態の手・足。両ファイルで同一) ----
// レンダーモードでも待機・歩行・走り・ジャンプ・落下・シールド・よろけ・
// 崖つかまり・回避・受け身・つかみ・アピール・気絶が何をしているか絵で分かるよう、
// computeFighterAnim の anim 値 (歩行の足の前後、ジャンプの脚上げ、シールドの腕、
// 崖つかまりの腕上げ、起き上がりの腕) を drawOverlayLimbs に流す
// (攻撃時と同じ手・足・同じしきい値)。
// 描かない状態: 攻撃中 (drawAttackOverlay が担当)、スティーブ (武器系の描画が別)、
// 埋まり (頭と肩だけのクリップと合わない)、ダウン (地面に横たわる transform が担当)、
// タンブル回転中 (レンダーが回転しており、回転していない手足がずれて見える)。
// 待機・中立は下の resting 判定で描かず、呼吸・まばたき (transform) だけになる。
function drawStateOverlay(
  ctx: Ctx, f: MatchState["fighters"][number], anim: FighterAnim,
  cx: number, cy: number, facing: 1 | -1, t: number,
): void {
  void t;
  if (f.attack || f.charId === "steve") return;
  // 196K: レンダー用のオーバーレイは描かない (drawAttackOverlay と同じ理由)。
  return;
  if (f.buried > 0 || f.downed > 0) return;
  if (Math.abs(anim.tumble) > 0.05) return;
  // 待機・中立では写真の手足が既にあるため何も描かない (安静値の腕は変位ではない)。
  // しゃがみ・シールド・つかみ・アピール・気絶・崖・被弾・着地隙は別ポーズのため描く。
  const resting =
    f.grounded && Math.abs(f.vx) < 30 && f.hitstun <= 0 && f.shieldBreak <= 0 && f.tauntT <= 0 &&
    !f.dodge && !f.shielding && !f.smashCharge && !f.ledge &&
    f.grabbing == null && f.grabbedBy == null && f.landingLag <= 0 && f.jumpSquat <= 0 &&
    f.grabWhiff <= 0 && getupAttackTime(f) <= 0 && !f.prevDown;
  if (resting) return;
  const u = f.h / 66;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(facing, 1);
  drawOverlayLimbs(ctx, f, anim, u);
  ctx.restore();
}


// ---- スティーブの HUD (素材数 + ツール段階。両ファイルで同一) ----
type SteveHud = {
  mats: { dirt: number; wood: number; stone: number; iron: number; gold: number; diamond: number; redstone: number };
  tier: string;
  durability: number | null;
};

function steveHudData(f: MatchState["fighters"][number]): SteveHud | null {
  const anyF = f as unknown as {
    steveMats?: Partial<SteveHud["mats"]> | null;
    steveTool?: { tier?: string; durability?: number } | null;
  };
  if (f.charId !== "steve" && !anyF.steveMats) return null;
  const m = anyF.steveMats;
  // エンジン未実装時は本家の開始時所持を表示 (土 36・木 18・鉄 3・レッドストーン 2。仕様書 §0)。
  const mats: SteveHud["mats"] = m
    ? { dirt: m.dirt ?? 0, wood: m.wood ?? 0, stone: m.stone ?? 0, iron: m.iron ?? 0, gold: m.gold ?? 0, diamond: m.diamond ?? 0, redstone: m.redstone ?? 0 }
    : { dirt: 36, wood: 18, stone: 0, iron: 3, gold: 0, diamond: 0, redstone: 2 };
  const tool = anyF.steveTool;
  return { mats, tier: tool?.tier ?? "wood", durability: tool?.durability ?? null };
}

// スティーブの素材アイコン (マイクラ風の絵。SVG で描く。drawSteveMatIcon と同じ見た目)。
function SteveMatIcon({ mat, size = 12 }: { mat: string; size?: number }) {
  const s = size;
  if (mat === "iron" || mat === "gold") {
    const c = mat === "iron" ? "#c8ccd0" : "#ffd60a";
    const o = mat === "iron" ? "#6b7178" : "#b8860b";
    return (
      <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
        <polygon points="4.5,2 11.5,2 14,14 2,14" fill={c} stroke={o} strokeWidth="1.5" />
        <rect x="5" y="4" width="6" height="2.5" fill="#ffffff" opacity="0.45" />
      </svg>
    );
  }
  if (mat === "diamond") {
    return (
      <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
        <polygon points="8,1 15,8 8,15 1,8" fill="#5deee6" stroke="#2aa7a0" strokeWidth="1.5" />
        <polygon points="8,1 12,8 8,8" fill="#ffffff" opacity="0.7" />
      </svg>
    );
  }
  const base = mat === "dirt" ? "#8a5f3c" : mat === "wood" ? "#c9a86f" : mat === "stone" ? "#9a9a9a" : "#a02020";
  const dark = mat === "dirt" ? "#6b4a2a" : mat === "wood" ? "#8b5a2b" : mat === "stone" ? "#6b6b6b" : "#ff2222";
  const light = mat === "dirt" ? "#a07840" : mat === "wood" ? "#e8d5a8" : mat === "stone" ? "#c8c8c8" : "#ff6a5e";
  return (
    <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
      <rect x="1" y="1" width="14" height="14" fill={base} stroke={dark} strokeWidth="1.5" />
      {mat === "wood" ? (
        <>
          <line x1="1" y1="5.5" x2="15" y2="5.5" stroke={dark} strokeWidth="1.5" />
          <line x1="1" y1="10.5" x2="15" y2="10.5" stroke={dark} strokeWidth="1.5" />
        </>
      ) : (
        <>
          <rect x="3" y="3.5" width="3.5" height="3.5" fill={dark} />
          <rect x="10" y="9" width="3.5" height="3.5" fill={dark} />
          <rect x="10.5" y="3" width="3" height="3" fill={light} />
          <rect x="3.5" y="10" width="3" height="3" fill={light} />
        </>
      )}
    </svg>
  );
}

// スティーブのツール (剣) アイコン。tier の色で描く。
function SteveToolIcon({ tier, size = 12 }: { tier: string; size?: number }) {
  const head = tier === "wood" ? "#c98f4e" : tier === "stone" ? "#9a9a9a" : tier === "iron" ? "#e8e8e8" : tier === "gold" ? "#ffd60a" : tier === "diamond" ? "#5deee6" : "#d8b58a";
  const handle = tier === "wood" ? "#8b5a2b" : tier === "stone" ? "#6b4a2a" : tier === "iron" ? "#7a6a55" : tier === "gold" ? "#8b5a2b" : tier === "diamond" ? "#7a5a3a" : "#8b5a2b";
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <rect x="7" y="1" width="2.5" height="8" fill={head} />
      <rect x="4" y="9" width="8" height="2" fill={handle} />
      <rect x="7" y="11" width="2.5" height="4" fill={handle} />
    </svg>
  );
}

function SteveHudRow({ data, align }: { data: SteveHud; align?: "left" | "right" }) {
  const mats: { key: keyof SteveHud["mats"]; label: string }[] = [
    { key: "dirt", label: "土" },
    { key: "wood", label: "木" },
    { key: "stone", label: "石" },
    { key: "iron", label: "鉄" },
    { key: "gold", label: "金" },
    { key: "diamond", label: "ダ" },
    { key: "redstone", label: "赤" },
  ];
  const tierLabel: Record<string, string> = { wood: "木", stone: "石", iron: "鉄", gold: "金", diamond: "ダ", fist: "素手" };
  const dur = data.durability == null ? null : Math.max(0, Math.round(data.durability));
  return (
    <div className={`mt-1 flex flex-wrap items-center gap-1 ${align === "right" ? "justify-end" : ""}`}>
      {mats.map((mm) => (
        <span key={mm.key} className="inline-flex items-center gap-0.5 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none text-white/90">
          <SteveMatIcon mat={mm.key} size={12} />
          {mm.label}{data.mats[mm.key]}
        </span>
      ))}
      <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
        <SteveToolIcon tier={data.tier} size={12} />
        {tierLabel[data.tier] ?? "木"}
        {dur == null ? "・—" : (
          <>
            <span className="inline-block h-1.5 w-8 overflow-hidden rounded bg-white/20">
              <span className="block h-full rounded" style={{ width: `${dur}%`, background: dur > 50 ? "#4ade80" : dur > 25 ? "#facc15" : "#ef4444" }} />
            </span>
            {dur}
          </>
        )}
      </span>
    </div>
  );
}


// ---- セフィロスの片翼の天使 HUD (本家): 発動中は残りポイント、
// 未発動は発動%までの進み具合を表示する (Steve HUD と同型)。
type WingHud = {
  winged: boolean;
  activationPct: number;
  points: number;
  damage: number;
};

function wingHudData(f: MatchState["fighters"][number]): WingHud | null {
  if (f.charId !== "sephiroth") return null;
  return {
    winged: f.winged,
    activationPct: f.wingedActivationPct,
    points: f.wingPoints,
    damage: f.damage,
  };
}

function WingHudRow({ data, align }: { data: WingHud; align?: "left" | "right" }) {
  const pct = data.winged
    ? Math.max(0, Math.min(100, (data.points / 110) * 100))
    : data.activationPct > 0
      ? Math.max(0, Math.min(100, (data.damage / data.activationPct) * 100))
      : 0;
  return (
    <div className={`mt-1 flex items-center gap-1 ${align === "right" ? "justify-end" : ""}`}>
      <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
        <span className={data.winged ? "text-violet-300" : "text-white/70"}>✦</span>
        {data.winged ? `片翼 ${Math.round(data.points)}` : `片翼 ${Math.round(data.activationPct)}%`}
      </span>
      <span className="h-2 w-16 overflow-hidden rounded-full bg-black/30">
        <span className="block h-full rounded-full bg-violet-400 transition-all" style={{ width: `${pct}%` }} />
      </span>
    </div>
  );
}
// ---- R.O.B. の燃料・ビーム・ジャイロ HUD (本家): ロボバーナーの燃料ゲージ、
// ロボビームの強化段階 (未チャージ / ロボビーム / スーパー)、ジャイロのため量と
// 所持を表示する (Wing HUD と同型)。
type RobHud = {
  fuel: number;
  beamStage: 0 | 1 | 2;
  gyroCharge: number;
  heldGyro: boolean;
};

function robHudData(f: MatchState["fighters"][number]): RobHud | null {
  if (f.charId !== "rob") return null;
  const beamF = f.robBeamT * 60;
  return {
    fuel: f.robFuel,
    beamStage: beamF >= 860 ? 2 : beamF >= 160 ? 1 : 0,
    gyroCharge: Math.min(1, Math.max(0, f.gyroChargeF / 92)),
    heldGyro: f.heldGyroOf != null,
  };
}

function RobHudRow({ data, align }: { data: RobHud; align?: "left" | "right" }) {
  return (
    <div className={`mt-1 flex flex-col gap-1 ${align === "right" ? "items-end" : "items-start"}`}>
      <div className="flex items-center gap-1">
        <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
          <span className="text-sky-300">燃</span>
          燃料 {Math.round(data.fuel * 100)}%
        </span>
        <span className="h-2 w-16 overflow-hidden rounded-full bg-black/30">
          <span className="block h-full rounded-full bg-sky-400 transition-all" style={{ width: `${Math.round(data.fuel * 100)}%` }} />
        </span>
      </div>
      <div className="flex items-center gap-1">
        <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
          <span className={data.beamStage === 2 ? "text-yellow-300" : data.beamStage === 1 ? "text-cyan-300" : "text-white/70"}>●</span>
          {data.beamStage === 2 ? "スーパービーム" : data.beamStage === 1 ? "ロボビーム" : "ビーム未チャージ"}
        </span>
        {data.gyroCharge > 0 ? (
          <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
            ジャイロ {Math.round(data.gyroCharge * 100)}%
          </span>
        ) : data.heldGyro ? (
          <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
            ジャイロ所持
          </span>
        ) : null}
      </div>
    </div>
  );
}

// ---- リトル・マックの KOゲージ HUD (本家 Power Meter): ゲージ 0-100 と
// MAX 状態、ストレートラッシュのため量を表示する (Wing HUD と同型)。
type MacHud = {
  gauge: number;
  max: boolean;
  charging: boolean;
  chargeFrac: number;
};

function macHudData(f: MatchState["fighters"][number]): MacHud | null {
  if (f.charId !== "littlemac") return null;
  return {
    gauge: f.koGauge,
    max: f.koGauge >= 100,
    charging: f.macLungeCharging,
    chargeFrac: Math.min(1, Math.max(0, f.macLungeChargeF / 119)),
  };
}

function MacHudRow({ data, align }: { data: MacHud; align?: "left" | "right" }) {
  return (
    <div className={`mt-1 flex flex-col gap-1 ${align === "right" ? "items-end" : "items-start"}`}>
      <div className="flex items-center gap-1">
        <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
          <span className={data.max ? "text-red-400" : "text-green-300"}>KO</span>
          {data.max ? "MAX" : `KO ${Math.round(data.gauge)}%`}
        </span>
        <span className="h-2 w-16 overflow-hidden rounded-full bg-black/30">
          <span className={`block h-full rounded-full transition-all ${data.max ? "bg-red-500" : "bg-green-400"}`} style={{ width: `${Math.round(data.gauge)}%` }} />
        </span>
      </div>
      {data.charging ? (
        <div className="flex items-center gap-1">
          <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
            ため {Math.round(data.chargeFrac * 100)}%
          </span>
          <span className="h-2 w-16 overflow-hidden rounded-full bg-black/30">
            <span className="block h-full rounded-full bg-yellow-400 transition-all" style={{ width: `${Math.round(data.chargeFrac * 100)}%` }} />
          </span>
        </div>
      ) : null}
    </div>
  );
}

// ---- ジョーカーの反逆ゲージ HUD (本家): ゲージ 0-100 とアルセーヌ召喚中・
// 残り時間を表示する (Mac HUD と同型)。
type JokerHud = {
  gauge: number;
  arsene: boolean;
  arseneT: number; // 残りフレーム
};

function jokerHudData(f: MatchState["fighters"][number]): JokerHud | null {
  if (f.charId !== "joker") return null;
  return {
    gauge: f.rebelGauge,
    arsene: f.arsene,
    arseneT: f.arseneT,
  };
}

// S-2511-NEW10 (1906): チーム色 4 色 (本家 SmashWiki「Team Battle」:
// 赤・青・緑の 3 チーム、8人乱闘では黄も選択可で計 4 色)。HUD のチーム
// バッジ (3 か所) とチーム選択 UI で共通して使う。V-2911-NEW194:
// 体のアウトライン表示は drawFighterOverlays 側。
const TEAM_BADGE: Array<{ label: string; bg: string; text: string }> = [
  { label: "赤", bg: "bg-red-700", text: "text-white" },
  { label: "青", bg: "bg-blue-700", text: "text-white" },
  { label: "緑", bg: "bg-green-700", text: "text-white" },
  { label: "黄", bg: "bg-yellow-500", text: "text-slate-900" },
];
function teamBadge(team: number): { label: string; bg: string; text: string } {
  return TEAM_BADGE[team] ?? { label: "", bg: "bg-slate-500", text: "text-white" };
}

// V-2911-NEW194: チーム色アウトラインの色 (TEAM_BADGE と同じ並び: 0=赤/1=青/2=緑/3=黄。
// canvas 描画用の hex。HUD のチームバッジ・味方半透明トグルはそのまま)。
const TEAM_OUTLINE_COLORS = ["#ef4444", "#3b82f6", "#22c55e", "#eab308"];

// V-2911-NEW192: 敗者の拍手のキャラ別差異 (旧版 SmashWiki「Results screen」Trivia。
// プリン・ミュウツー・アイスクライマーは拍手しない、ワリオは挑発する。新版では
// 削除されているため確度は中。専用アートは作らず既存ポーズの流用にとどめる。
// 現行ロースター20キャラに該当キャラはいないため、将来の追加キャラ用の分岐)。
const LOSER_NO_CLAP_CHAR_IDS = new Set(["jigglypuff", "mewtwo", "iceclimbers", "iceClimbers"]);
function loserResultAnimClass(charId: string): string {
  if (charId === "wario") return "fg-loser-taunt";
  if (LOSER_NO_CLAP_CHAR_IDS.has(charId)) return "fg-loser-nod";
  return "fg-loser-clap";
}

// V-2911-NEW205: No Contest 画面のキャラ別サイズ (本家 Results screen 頁 L662-663:
// クッパ・ガノンドロフは縮み、ベヨネッタ・キャプテン・ファルコンは大きくなる)。
// 倍率は頁にないため暫定値: 縮小 0.8倍 / 拡大 1.25倍。ベヨネッタは現行ロースターに
// いないが将来の追加キャラ用に含める (キャプテン・ファルコンの id は "falcon")。
const NO_CONTEST_SIZE_SCALE: Record<string, number> = { bowser: 0.8, ganondorf: 0.8, bayonetta: 1.25, falcon: 1.25 };
function noContestResultSize(base: number, charId: string): number {
  return Math.round(base * (NO_CONTEST_SIZE_SCALE[charId] ?? 1));
}

// V-2911-NEW198 / V-2911-NEW199: 勝利ポーズのカメラ・キャラ別演出。
// チーム戦では本家は勝利ポーズを追ってカメラが動かない (ジョーカーだけ通常の動くカメラ)。
// ジョーカーは左へ走り続け赤い背景がパン、サイモンはジャンプして鞭を振りカメラが横視点に
// 切り替わる。専用アートなしのため CSS アニメ・背景の近似。サイモンは現行ロースターに
// いないが将来の追加キャラ用に分岐を残す。
function victoryPoseClass(charId: string, poseIdx: number, isTeamBattle: boolean): string {
  if (charId === "joker") return "fg-victory-joker";
  if (charId === "simon") return "fg-victory-simon";
  if (isTeamBattle) return "fg-victory-static";
  return poseIdx === 0 ? "fg-victory-zoom" : poseIdx === 1 ? "fg-victory-sway" : "fg-victory-bounce";
}

// V-2911-NEW196: ジョーカーの切りふだ直行時の怪盗団のセリフ (音声素材は使わない。
// テキストのみ。Results screen 頁: 勝者アナウンスはなく怪盗団のセリフになる)。
const JOKER_FS_QUOTE = "見事なショウだったな";

// N-FFA-UI: HUD の 1 人分の型。p1/p2 の形に FSメーター・チームを足したもの。
// hud.players はこの型の配列 (2〜4 人)。p1/p2 は 2 人表示の互換用に
// players[0]/[1] と同じオブジェクトを入れる。
type FighterHudPlayer = {
  name: string; damage: number; hp: number; stocks: number;
  steve: SteveHud | null; wing: WingHud | null; rob: RobHud | null; mac: MacHud | null; joker: JokerHud | null;
  charId: CharacterId; kos: number; koCount: number; dealt: number; taken: number; sd: number;
  /** S-2911-NEW154: タイム戦のポイント (KO数 − 自滅数。ローカルと同じ式。
      HUD のポイント表示・結果画面で使う)。 */
  points: number;
  attacksThrown: number; attacksHit: number; maxHitDealt: number; groundTime: number; airTime: number;
  rage: boolean; eyeGlow: boolean; /** V-2911-NEW218: パリィ成功時のポートレート目輝き (parryFlash > 0)。 */ parryGlint: boolean; nearHud: boolean;
  /** N-QP-FSITEM: FSメーター (0〜100%。fsMeterOn のときだけ表示)。 */
  fsMeter: number;
  /** N-FS-TRIGGER: 切りふだ発動直後の演出残り時間 (秒。>0 の間は発動中)。 */
  fsTriggerT: number;
  /** S-2511-NEW1 (1106): 切りふだ待機中か (FSメーター満タンでスタンバイ)。
      エンジンが fsStandby を立てる (fighterEngine.ts:11025)。バッジ表示に使う。 */
  fsStandby: boolean;
  /** V-0906-NEW3: 切りふだの発動回数 (結果画面の Final Smashes 用。エンジンの fsUsed)。 */
  fsUsed: number;
  /** V-2911-NEW186: 結果画面の詳細スタッツ用 (泳いだ時間・拾ったアイテム・変身時間・チーム攻撃)。
      エンジンが f.swimTime / f.itemsGrabbed / f.transformTime / f.teamAttacks に加算する。 */
  swimTime: number; itemsGrabbed: number; transformTime: number; teamAttacks: number;
  /** N-QP-TEAM: チーム (0=赤 / 1=青 / 2=緑 / 3=黄 / -1=なし)。 */
  team: number;
  /** N-RESULT-MISSING: 回復量 (結果画面用。エンジンが fighterEngine.ts:10616 で f.totalHeal に加算し、スナップショット経由で実値が届く)。 */
  totalHeal: number;
  /** N-RESULT-MISSING: 最高蓄積 (結果画面用)。 */
  peakDamage: number;
  /** N-RESULT-MISSING: ふっとばし距離の最大 (m。結果画面用)。 */
  maxLaunchDist: number;
  /** N-RESULT-MISSING: 最長無攻撃時間 (秒。結果画面用。表示時は試合終了時点までの余りも加える)。 */
  longestNoAttack: number;
  /** N-RESULT-MISSING: 最後に攻撃を出した時刻 (fightTime。結果画面の余り計算用)。 */
  lastAttackAt: number;
  /** V-1706-NEW10: 一度でもダメージを受けたか (ダメージメーターの小数点シフト用)。 */
  everDamaged: boolean;
};

type FighterHud = {
  p1: FighterHudPlayer; p2: FighterHudPlayer;
  /** N-FFA-UI: 全員分の HUD (2〜4 人)。 */
  players: FighterHudPlayer[];
  /** N-QP-FSITEM: FSメーター表示が ON か。 */
  fsMeterOn: boolean;
  /** N-QP-TEAM: チーム戦か。 */
  teamMode: boolean;
  /** S-2911-NEW154: タイム戦か (サーバー state 経由。true のとき HUD は
      ストックの代わりにポイントを表示する。ローカルと同じ)。 */
  timeBattle: boolean;
  /** V-2911-NEW196: ジョーカーの切りふだ直行 (B班のサーバー対応後に state に載る。無ければ false で通常表示)。 */
  jokerFsDirect: boolean;
  staminaHp: number; time: number; fightTime: number; over: boolean; timeoutWin: boolean;
  /** V-2911-NEW219: 残り時間 (制限時間なしは null)。ローカルの hud.timeLeft と同じ。 */
  timeLeft: number | null;
  /** V-2911-NEW219: サドンデス中か。ローカルと同じくタイマー欄に "SD" を出す。 */
  suddenDeath: boolean;
  lastKoDamage: number; lastKoSlot: number; ko: { loser: number; seq: number; age: number } | null;
};

function JokerHudRow({ data, align }: { data: JokerHud; align?: "left" | "right" }) {
  return (
    <div className={`mt-1 flex flex-col gap-1 ${align === "right" ? "items-end" : "items-start"}`}>
      <div className="flex items-center gap-1">
        <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
          <span className={data.arsene ? "text-purple-300" : "text-red-300"}>反逆</span>
          {data.arsene ? "アルセーヌ" : `反逆 ${Math.round(data.gauge)}%`}
        </span>
        <span className="h-2 w-16 overflow-hidden rounded-full bg-black/30">
          <span className={`block h-full rounded-full transition-all ${data.arsene ? "bg-purple-500" : "bg-red-400"}`} style={{ width: `${Math.round(data.gauge)}%` }} />
        </span>
      </div>
      {data.arsene ? (
        <div className="flex items-center gap-1">
          <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
            残り {Math.ceil(data.arseneT / 60)}秒
          </span>
        </div>
      ) : null}
    </div>
  );
}

// ---- ファイターの公式レンダー画像 ----
// public/fighter-renders/<file>.png.b64 (512px 透過 PNG を base64 化したテキスト。
// GitHub への push はバイナリを送れないためテキスト化してある)。初回描画時に
// fetch で読み、data URI にして Image に渡す。モジュールレベルの Map でキャッシュする。
// 画像がまだ無い・読めない間は従来のベクター描画にフォールバックする。
// 196K: レンダーはキャラ選択画面・ポートレート専用。試合中の drawCharacter は
// レンダーを使わず、フレーム絵が無ければベクター描画に進む。
// ファイル名は charId と同じ。ただしドンキーコングだけ dk.png.b64。
function renderFileName(charId: CharacterId): string {
  return charId === "donkeyKong" ? "dk" : charId;
}
const RENDER_CACHE = new Map<string, HTMLImageElement>();
const RENDER_FAILED = new Set<string>();
function loadFighterRender(charId: CharacterId): HTMLImageElement | null {
  if (typeof window === "undefined") return null;
  if (RENDER_FAILED.has(charId)) return null;
  const hit = RENDER_CACHE.get(charId);
  if (hit) return hit;
  const img = new Image();
  img.onload = () => { /* 読み込み完了 (getFighterRender が拾う) */ };
  img.onerror = () => { RENDER_FAILED.add(charId); };
  RENDER_CACHE.set(charId, img);
  fetch(`/fighter-renders/${renderFileName(charId)}.png.b64`)
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error("render not found"))))
    .then((b64) => { img.src = `data:image/png;base64,${b64.trim()}`; img.decode?.().catch(() => {}); })
    .catch(() => { RENDER_FAILED.add(charId); RENDER_CACHE.delete(charId); });
  return img;
}
// 読めた画像だけ返す。読み込み中・失敗時は null (ベクター描画へ)。
function getFighterRender(charId: CharacterId): HTMLImageElement | null {
  const img = loadFighterRender(charId);
  if (!img || !img.complete || img.naturalWidth === 0) return null;
  return img;
}
// P0-G: キャッシュにある画像だけ返す (fetch は開始しない)。ロビーの
// 選択セルはこれで「読み込み済みのものだけ表示」にする。
function getCachedFighterRender(charId: CharacterId): HTMLImageElement | null {
  const img = RENDER_CACHE.get(charId);
  if (!img || !img.complete || img.naturalWidth === 0) return null;
  return img;
}
// ===== 1F フレーム絵ローダー (138) =====
// public/fighter-frames/<char>/<move>/manifest.json を読み、選択したキャラの
// 技のフレームだけ遅延読み込みする (全キャラ・全技を事前読込しない。軽量のため)。
// 絵がない技は manifest が 404 になり、1枚レンダーにフォールバックする。
type FighterFrameManifest = {
  char: string; move: string; canvas?: number; scale?: number; cycle?: number;
  frames: Array<{ f: number; file: string; feet_offset_y: number; bbox: [number, number, number, number] }>;
};
type FighterFrameImage = { img: HTMLImageElement; feetOffsetY: number; canvas: number | undefined };
// 攻撃 kind → フレームフォルダ名 (サンプル: jab / fair / dashAttack)。
// フォルダがない kind (air / special / カズヤのコマンド技等) は絵なし扱い。
const FRAME_MOVE_NAME: Partial<Record<string, string>> = {
  jab: "jab", dash: "dashAttack", fair: "fair", nair: "nair", bair: "bair", uair: "uair", dair: "dair",
  ftilt: "ftilt", utilt: "utilt", dtilt: "dtilt",
  fsmash: "fsmash", usmash: "usmash", dsmash: "dsmash",
  neutralB: "neutralB", sideB: "sideB", upB: "upB", downB: "downB",
  // K-R2: カズヤのコマンド技・斜め強・しゃがみジャブ (2026-11-24)。
  uftilt: "uftilt",
  dftilt: "dftilt",
  crouchJab: "crouchJab",
  wgf: "wgf",
  ewgf: "ewgf",
  demonGodFist: "demonGodFist",
  dragonUppercut: "dragonUppercut",
  gatesOfHell: "gatesOfHell",
  rageDrive: "rageDrive",
  spinningDemon: "spinningDemon",
  doubleDashAttack: "doubleDashAttack",
  // V-FR5: つかみ・投げ・つかみ攻撃 (178d)。f.grabbing / f.throwAnim から選ぶ。
  grab: "grab", fthrow: "fthrow", bthrow: "bthrow", uthrow: "uthrow", dthrow: "dthrow", pummel: "pummel",
};
// 基本状態 → フレームフォルダ名 (V-FR1)。攻撃 kind とは別扱い。
// V-FR2: 移動ダッシュは "dash" (mario/dash は移動ダッシュの絵)、
// ダッシュアタックは "dashAttack" (フォルダ未作成のため絵なし扱い)。
// フォルダがない状態は絵なし扱い (manifest 404 → 1枚レンダーにフォールバック)。
const FRAME_STATE_NAME: Partial<Record<string, string>> = {
  idle: "idle", walk: "walk", dash: "dash", run: "run",
  crouch: "crouch", shield: "shield", jumpsquat: "jumpsquat",
  ledge: "ledge", platdrop: "platdrop",
  shorthop: "shorthop", fullhop: "fullhop", doublejump: "doublejump",
  airdrift: "airdrift", fastfall: "fastfall", airdodge: "airdodge",
  helpless: "helpless", wallcling: "wallcling", walljump: "walljump",
  footstool: "footstool", landlag: "landlag", turnaround: "turnaround",
};
// カラー (コスチューム) 選択 (196F): キャラ別 8色パレット (fighterCharacters.ts
// の palettes。本家 SSBU のオルトコスチューム準拠)。色替えは canvas filter の
// 近似 (hue-rotate / 黒・白・灰は grayscale+brightness)。0 = 通常色。
// 汎用フォールバック (palettes 未定義のキャラ用。旧 P2-12 の 8色相当)。
const FALLBACK_PALETTES: CharPalette[] = [
  { name: "通常", filter: "", main: "#e52521" },
  { name: "カラー2", filter: "hue-rotate(45deg)", main: "#ffb703" },
  { name: "カラー3", filter: "hue-rotate(90deg)", main: "#80ed99" },
  { name: "カラー4", filter: "hue-rotate(140deg)", main: "#4cc9f0" },
  { name: "カラー5", filter: "hue-rotate(180deg)", main: "#4361ee" },
  { name: "カラー6", filter: "hue-rotate(220deg)", main: "#7209b7" },
  { name: "カラー7", filter: "hue-rotate(270deg)", main: "#f72585" },
  { name: "カラー8", filter: "hue-rotate(320deg)", main: "#ff758f" },
];
function palettesOf(charId: CharacterId): CharPalette[] { return getCharacter(charId).palettes ?? FALLBACK_PALETTES; }
function paletteOf(charId: CharacterId, idx: number): CharPalette {
  const ps = palettesOf(charId);
  return ps[((idx % ps.length) + ps.length) % ps.length] ?? ps[0] ?? FALLBACK_PALETTES[0]!;
}
function colorFilterFor(charId: CharacterId, idx: number): string { return paletteOf(charId, idx).filter; }
function colorNameFor(charId: CharacterId, idx: number): string { return paletteOf(charId, idx).name; }
const FRAME_MANIFEST_CACHE = new Map<string, FighterFrameManifest | null>();
const FRAME_MANIFEST_PENDING = new Set<string>();
const FRAME_IMG_CACHE = new Map<string, HTMLImageElement>();
const FRAME_IMG_FAILED = new Set<string>();
// LRU (技単位の真の LRU。旧は manifest fetch 成功時にしか touch されず実質
// FIFO で、コメントの「直近 4 技」と上限 32 技も不一致だった。2026-11-24
// フレーム読み込み班: 使用時 (getFighterFrameImage) に touch する真の LRU
// にし、上限を技数ではなく総フレーム数ベースに変えた。マリオ 1 人で 876
// フレーム・2 人で最大 1752 フレームのため、技数 32 では試合開始前に
// プリロードした絵が追放されるスラッシング構造だった)。
// 予算 1200 フレーム ≒ デコード済みで最大 ~100MB 目安 (1 コマ ~114×192px
// ×4B ≒ 88KB)。通常キャラは 1 人 100〜150 フレームのため 2〜4 人分は
// 余裕で収まり、マリオ同士でも pin 済みの基本状態 + 直近の技が残る。
const FRAME_CACHE_MAX_FRAMES = 1200;
const FRAME_LRU: string[] = [];
const FRAME_LRU_FRAMES = new Map<string, Set<string>>();
let FRAME_CACHE_FRAME_COUNT = 0;
// 追放対象外 (pin) の技キー `${charId}/${move}`。常駐する基本状態
// (idle/walk/run/dash)。試合中に何度も使うため追放すると再取得の往復で
// カクつく。pin 分が予算を超えても追放しない (上限はソフトキャップ)。
// pin は直近 4 キャラ分までに絞る (framePinChar)。対戦人数の上限が 4 人
// のため、それ以上古いキャラの pin は外して追放対象に戻す。
const FRAME_PINNED_MOVES = new Set<string>();
const FRAME_PINNED_STATE_MOVES = ["idle", "walk", "run", "dash", "airdrift", "fullhop"];
const FRAME_PINNED_CHAR_ORDER: CharacterId[] = [];
function framePinChar(charId: CharacterId): void {
  if (!FRAME_PINNED_CHAR_ORDER.includes(charId)) FRAME_PINNED_CHAR_ORDER.push(charId);
  while (FRAME_PINNED_CHAR_ORDER.length > 4) {
    const old = FRAME_PINNED_CHAR_ORDER.shift();
    if (!old) break;
    for (const m of FRAME_PINNED_STATE_MOVES) FRAME_PINNED_MOVES.delete(`${old}/${m}`);
  }
}
function framePinMove(moveKey: string): void {
  FRAME_PINNED_MOVES.add(moveKey);
}
// デコード完了の追跡 (DRAWP-1 の decode() は待たれず完了フラグも無かった)。
// FRAME_IMG_DECODED に入ったコマだけ描画対象にする (getFighterFrameImage)。
const FRAME_IMG_DECODED = new Set<string>();
const FRAME_IMG_DECODE = new Map<string, Promise<void>>();
// 1 ファイル = 1 fetch の進行中ガード (ファイル単位。旧の技単位 pending は
// バックグラウンド段階取得と使用時の一気読みが衝突して止まるため廃止)。
const FRAME_IMG_FETCHING = new Set<string>();
// 技単位の取得中ファイル数。プリロードの繰り返し呼び出しで同じ技の
// filter 走査を繰り返さないためのガード。
const FRAME_MOVE_FETCHING = new Map<string, number>();
// 全コマ (失敗分を除く) がキャッシュ済みの技キー。入っていれば
// fetchFighterFrameImages は filter 走査なしで即 return する。
const FRAME_MOVE_LOADED = new Set<string>();
// プリロードで先に読む各技の先頭コマ数。残りはバックグラウンドで段階取得。
const FRAME_PRELOAD_FIRST_N = 6;
const FRAME_BG_CHUNK = 12;
function frameEvictMove(moveKey: string): void {
  const keys = FRAME_LRU_FRAMES.get(moveKey);
  if (keys) {
    for (const k of keys) {
      FRAME_IMG_CACHE.delete(k);
      FRAME_IMG_DECODED.delete(k);
      FRAME_IMG_DECODE.delete(k);
    }
    FRAME_CACHE_FRAME_COUNT -= keys.size;
  }
  FRAME_LRU_FRAMES.delete(moveKey);
  FRAME_MOVE_LOADED.delete(moveKey);
}
function frameTouchMove(moveKey: string): void {
  // DRAWP-T1 (重さ改善 2026-11-27): 描画パスから毎フレーム呼ばれるため、
  // 既に末尾 (最新) で予算内なら indexOf + splice を丸ごと省く。
  // 順序は変わらず、追放チェックも予算超過時だけ走るため意味は同じ。
  if (FRAME_LRU[FRAME_LRU.length - 1] === moveKey && FRAME_CACHE_FRAME_COUNT <= FRAME_CACHE_MAX_FRAMES) return;
  const i = FRAME_LRU.indexOf(moveKey);
  if (i >= 0) FRAME_LRU.splice(i, 1);
  FRAME_LRU.push(moveKey);
  // 予算は技数ではなく総フレーム数。pin された基本状態は追放しない。
  // 最も古い非 pin 技から追放する。ただし 1 技が動画ダンプ (platdrop 208F
  // 等) の場合、2F 超過のためだけに 208F 全体を追放すると予算を大幅に
  // 下回る (1202→994 の実測) ため、超過分に収まる最も古い技を優先する
  // (best-fit)。収まる技が無ければ最も古い技を追放する (必ず進捗する)。
  while (FRAME_CACHE_FRAME_COUNT > FRAME_CACHE_MAX_FRAMES) {
    const over = FRAME_CACHE_FRAME_COUNT - FRAME_CACHE_MAX_FRAMES;
    let idx = FRAME_LRU.findIndex((k) => !FRAME_PINNED_MOVES.has(k) && (FRAME_LRU_FRAMES.get(k)?.size ?? 0) <= over);
    if (idx < 0) idx = FRAME_LRU.findIndex((k) => !FRAME_PINNED_MOVES.has(k));
    if (idx < 0) break;
    const old = FRAME_LRU[idx];
    FRAME_LRU.splice(idx, 1);
    if (old) frameEvictMove(old);
  }
}
// ゲームFに対応するコマ (なければ直前のコマでポーズを保つ。なければ最初)。
function frameEntryFor(manifest: FighterFrameManifest, gameFrame: number): FighterFrameManifest["frames"][number] | null {
  if (!manifest.frames.length) return null;
  let best = manifest.frames[0];
  for (const fr of manifest.frames) {
    if (fr.f <= gameFrame) best = fr; else break;
  }
  return best;
}
// DRAWP-1: 画像は読み込み完了時 (src 設定時) に img.decode() で先行デコードする。
// 旧は初回 drawImage 時に遅延デコードが走り、新しいポーズの絵が出るフレームで
// 5-60ms のスパイクが出ていた (対戦中のカクつきの一因)。デコード済みなら
// drawImage は安い。失敗時は reject を無視 (従来通り complete 判定に任せる)。
// 2026-11-24 フレーム読み込み班: decode() の promise を FRAME_IMG_DECODE に
// 保持し、完了を FRAME_IMG_DECODED に記録する (完了したコマだけ描画対象)。
// opts.firstN 指定時は先頭 firstN コマだけ読み、残りは done() から
// バックグラウンドで 12 コマずつ段階取得する (間引きではなく順序変更)。
function fetchFighterFrameImages(charId: CharacterId, move: string, manifest: FighterFrameManifest, opts?: { firstN?: number }): void {
  const key = `${charId}/${move}`;
  // (3) キャッシュヒット時は filter 走査をせず即 return する。
  if (FRAME_MOVE_LOADED.has(key)) return;
  // プリロードの繰り返し呼び出しで、取得中の技を何度も filter 走査しない。
  if (opts?.firstN != null && (FRAME_MOVE_FETCHING.get(key) ?? 0) > 0) return;
  const missing = manifest.frames.filter((fr) => {
    const fk = `${key}/${fr.file}`;
    return !FRAME_IMG_CACHE.has(fk) && !FRAME_IMG_FAILED.has(fk) && !FRAME_IMG_FETCHING.has(fk);
  });
  if (!missing.length) {
    if ((FRAME_MOVE_FETCHING.get(key) ?? 0) <= 0) FRAME_MOVE_LOADED.add(key);
    return;
  }
  const batch = opts?.firstN != null ? missing.slice(0, opts.firstN) : missing;
  let left = batch.length;
  const done = () => {
    if (--left > 0) return;
    const stillMissing = manifest.frames.some((fr) => {
      const fk = `${key}/${fr.file}`;
      return !FRAME_IMG_CACHE.has(fk) && !FRAME_IMG_FAILED.has(fk);
    });
    if (!stillMissing) { FRAME_MOVE_LOADED.add(key); return; }
    // 先頭コマだけ読んだプリロード時は、残りをバックグラウンドで段階取得する
    // (platdrop 208F / dash 173F のような動画ダンプを一気に読まないため)。
    if (opts?.firstN != null) {
      setTimeout(() => fetchFighterFrameImages(charId, move, manifest, { firstN: FRAME_BG_CHUNK }), 0);
    }
  };
  for (const fr of batch) {
    const fk = `${key}/${fr.file}`;
    const img = new Image();
    img.onerror = () => { FRAME_IMG_FAILED.add(fk); };
    FRAME_IMG_CACHE.set(fk, img);
    let set = FRAME_LRU_FRAMES.get(key);
    if (!set) { set = new Set(); FRAME_LRU_FRAMES.set(key, set); }
    if (!set.has(fk)) { set.add(fk); FRAME_CACHE_FRAME_COUNT += 1; }
    FRAME_IMG_FETCHING.add(fk);
    FRAME_MOVE_FETCHING.set(key, (FRAME_MOVE_FETCHING.get(key) ?? 0) + 1);
    fetch(`/fighter-frames/${charId}/${move}/${fr.file}`)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error("frame not found"))))
      .then((b64) => {
        img.src = `data:image/${fr.file.includes(".webp.") ? "webp" : "png"};base64,${b64.trim()}`;
        // (4) decode() の promise を保持し、完了したものだけ描画対象にする。
        // 1 秒経っても終わらない環境では complete 判定にフォールバック
        // (永久に絵が出ないのを防ぐ)。
        try {
          const dp = img.decode?.();
          if (dp) {
            FRAME_IMG_DECODE.set(fk, dp);
            dp.then(() => { FRAME_IMG_DECODED.add(fk); }).catch(() => {});
            setTimeout(() => { if (FRAME_IMG_CACHE.get(fk) === img) FRAME_IMG_DECODED.add(fk); }, 1000);
          } else {
            FRAME_IMG_DECODED.add(fk);
          }
        } catch { /* decode 未対応は complete 判定に任せる */ }
      })
      .catch(() => {
        FRAME_IMG_FAILED.add(fk);
        FRAME_IMG_CACHE.delete(fk);
        const s = FRAME_LRU_FRAMES.get(key);
        if (s && s.delete(fk)) FRAME_CACHE_FRAME_COUNT -= 1;
        FRAME_IMG_DECODED.delete(fk);
        FRAME_IMG_DECODE.delete(fk);
      })
      .finally(() => {
        FRAME_IMG_FETCHING.delete(fk);
        const n = (FRAME_MOVE_FETCHING.get(key) ?? 1) - 1;
        if (n <= 0) FRAME_MOVE_FETCHING.delete(key);
        else FRAME_MOVE_FETCHING.set(key, n);
        done();
      });
  }
}
// DRAWP-T1-9item1: ローダーが読んだデコード済みコマを FRAME_IMG_CACHE へ入れる。
// ローダー側の Image をそのまま使うため、ゲーム側の二度目の fetch + デコードが要らない。
// 既にキャッシュ (ゲーム側が先に fetch 済み)・失敗済みの場合は何もしない。
function sinkFighterFrame(charId: string, move: string, file: string, img: HTMLImageElement): void {
  const fk = `${charId}/${move}/${file}`;
  if (FRAME_IMG_CACHE.has(fk) || FRAME_IMG_FAILED.has(fk)) return;
  FRAME_IMG_CACHE.set(fk, img);
  const moveKey = `${charId}/${move}`;
  let set = FRAME_LRU_FRAMES.get(moveKey);
  if (!set) { set = new Set(); FRAME_LRU_FRAMES.set(moveKey, set); }
  if (!set.has(fk)) { set.add(fk); FRAME_CACHE_FRAME_COUNT += 1; }
  FRAME_IMG_DECODED.add(fk);
}
function loadFighterFrameManifest(charId: CharacterId, move: string, opts?: { firstN?: number }): FighterFrameManifest | null {
  if (typeof window === "undefined") return null;
  const key = `${charId}/${move}`;
  if (FRAME_MANIFEST_CACHE.has(key)) {
    const man = FRAME_MANIFEST_CACHE.get(key) ?? null;
    if (man) {
      if (FRAME_PINNED_STATE_MOVES.includes(move)) framePinMove(key);
      frameTouchMove(key);
      fetchFighterFrameImages(charId, move, man, opts);  // 追放された画像を再取得
    }
    return man;
  }
  if (FRAME_MANIFEST_PENDING.has(key)) return null;
  FRAME_MANIFEST_PENDING.add(key);
  fetch(`/fighter-frames/${charId}/${move}/manifest.json`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error("manifest not found"))))
    .then((j: FighterFrameManifest) => {
      FRAME_MANIFEST_CACHE.set(key, j);
      if (FRAME_PINNED_STATE_MOVES.includes(move)) framePinMove(key);
      fetchFighterFrameImages(charId, move, j, opts);
      frameTouchMove(key);
    })
    .catch(() => { FRAME_MANIFEST_CACHE.set(key, null); });
  return null;
}
function getFighterFrameImage(charId: CharacterId, move: string, manifest: FighterFrameManifest, entry: FighterFrameManifest["frames"][number]): FighterFrameImage | null {
  const fk = `${charId}/${move}/${entry.file}`;
  const img = FRAME_IMG_CACHE.get(fk);
  if (!img || !img.complete || img.naturalWidth === 0) return null;
  // (1) 使用時に touch する真の LRU。描画パスから毎フレーム呼ばれるため、
  // 今まさに使われている技・基本状態が追放されることはない。
  frameTouchMove(`${charId}/${move}`);
  // (4) decode() が完了したコマだけ描画対象にする。decode 未対応の環境では
  // promise が無いため complete 判定だけで通す。complete ガードは残す。
  if (!FRAME_IMG_DECODED.has(fk) && FRAME_IMG_DECODE.has(fk)) return null;
  return { img, feetOffsetY: entry.feet_offset_y, canvas: manifest.canvas };
}
// 攻撃 kind → ゲームFのコマ (なければ直前のコマでポーズを保つ。なければ最初)。
function getFighterFrame(charId: CharacterId, kind: string, gameFrame: number): FighterFrameImage | null {
  const move = FRAME_MOVE_NAME[kind];
  if (!move) return null;
  return getFighterFrameByFolderName(charId, move, gameFrame);
}
// フォルダ名を直接指定してゲームFのコマを取る (弱の連段の段別フォルダ jab/<段> 用)。
// manifest が無い (404 → null キャッシュ) 場合は null を返し、呼び出し側が従来フォルダへフォールバックする。
function getFighterFrameByFolderName(charId: CharacterId, folder: string, gameFrame: number): FighterFrameImage | null {
  const manifest = loadFighterFrameManifest(charId, folder);
  if (!manifest) return null;
  const entry = frameEntryFor(manifest, gameFrame);
  if (!entry) return null;
  return getFighterFrameImage(charId, folder, manifest, entry);
}
// 基本状態のフォルダ → ゲームFのコマ (1ショットの状態用。なければ直前のコマ)。
function getFighterFrameByFolder(charId: CharacterId, key: string, gameFrame: number): FighterFrameImage | null {
  const move = FRAME_STATE_NAME[key];
  if (!move) return null;
  const manifest = loadFighterFrameManifest(charId, move);
  if (!manifest) return null;
  const entry = frameEntryFor(manifest, gameFrame);
  if (!entry) return null;
  return getFighterFrameImage(charId, move, manifest, entry);
}
// 基本状態 → 循環位相 (0〜1) のコマ。歩き・走り・ダッシュは移動距離で循環する。
function getFighterStateFrame(charId: CharacterId, key: string, phase01: number): FighterFrameImage | null {
  const move = FRAME_STATE_NAME[key];
  if (!move) return null;
  const manifest = loadFighterFrameManifest(charId, move);
  if (!manifest || !manifest.frames.length) return null;
  const p = ((phase01 % 1) + 1) % 1;
  const entry = manifest.frames[Math.floor(p * manifest.frames.length)];
  if (!entry) return null;
  return getFighterFrameImage(charId, move, manifest, entry);
}
// ストライド (1サイクルで進む距離 px) = 速度 × サイクル時間。
// サイクル時間は manifest の cycle (ビデオフレーム数 @30fps) から。
// フォルダは1サイクル分にトリミング済みのため、位相 0..1 = 1サイクル。
// 旧 0.045 rad/px (140px/周) は本家の約7倍速だった。
function fighterStridePx(charId: CharacterId, key: string): number {
  const ch = getCharacter(charId);
  const move = FRAME_STATE_NAME[key];
  const manifest = move ? loadFighterFrameManifest(charId, move) : null;
  const cycle = manifest && typeof (manifest as any).cycle === "number" && (manifest as any).cycle > 0
    ? (manifest as any).cycle
    : manifest ? manifest.frames.length : 12;
  const spd = key === "walk" ? ch.walkSpeed : key === "run" ? ch.runSpeed : ch.dashSpeed;
  return Math.max(60, 410 * spd * (cycle / 30));
}
// パンメルの検出 (V-FR5): パンメルは f.attack を立てないため、pummelCd の
// リセット (0 付近 → 間隔/60) で「今パンメルした」を検出する。パンメル間隔は
// キャラ別 (エンジン PUMMEL_INTERVAL_F: 15〜33F) のため、リセットの検出は
// 値の跳ね上がりで見る (間隔を知らなくてよい)。検出から 0.13 秒 (~8F) だけ
// つかみ攻撃の姿勢を出す。描画ループは毎フレーム fighterFrameFor を呼ぶため、
// リセットの見逃しはない (跳ね上がりは 0.25 秒以上で数ティック残る)。
const PUMMEL_LAST_CD = new Map<number, number>();
const PUMMEL_LAST_AT = new Map<number, number>();
function justPummeled(f: MatchState["fighters"][number]): boolean {
  if (f.grabbing == null || f.throwAnim) return false;
  const prev = PUMMEL_LAST_CD.get(f.id);
  const cur = f.pummelCd;
  PUMMEL_LAST_CD.set(f.id, cur);
  const now = typeof performance !== "undefined" ? performance.now() : 0;
  if (prev != null && cur > prev + 0.05) PUMMEL_LAST_AT.set(f.id, now);
  const at = PUMMEL_LAST_AT.get(f.id);
  return at != null && now - at < 130;
}
function nowMs(): number { return typeof performance !== "undefined" ? performance.now() : 0; }
// ---- 196Z3 UI: 昇格フォルダ (shorthop/doublejump/landlag/turnaround/walljump) の開始時刻 ----
// fighterFrameFor は描画ループから毎フレーム呼ばれるため、ここで状態遷移を
// 見て各状態の開始時刻を記録できる (justPummeled と同じ方式)。描画側の記録で、
// エンジンの状態は変えない。オンラインは 30Hz スナップショットのため、開始
// 時刻は最大 ~2F ずれる (表示上は誤差の範囲)。
type JumpTrack = {
  prevGrounded: boolean;
  sawJumpSquat: boolean;
  shortHop: boolean;
  lastJumpsLeft: number;
  djAirT: number; // 二段ジャンプ開始時の airT (-1 = なし)
  lastWallJumps: number;
  wjAirT: number; // 壁ジャンプ開始時の airT (-1 = なし)
  landAt: number; // 着地ラグ開始 (performance.now、0 = なし)
  lastFacing: 1 | -1;
  turnAt: number; // 振り向き開始 (performance.now、0 = なし)
  lastX: number; // 移動距離メーター用の前フレーム x
  dist: number; // 地上での累積移動距離 px (V-FR6)
};
const JUMP_TRACK = new Map<number, JumpTrack>();
function jumpTrack(f: MatchState["fighters"][number]): JumpTrack {
  let tr = JUMP_TRACK.get(f.id);
  if (!tr) {
    tr = {
      prevGrounded: f.grounded, sawJumpSquat: false, shortHop: false,
      lastJumpsLeft: f.jumpsLeft, djAirT: -1, lastWallJumps: f.wallJumps, wjAirT: -1,
      landAt: 0, lastFacing: f.facing, turnAt: 0,
      lastX: f.x, dist: 0,
    };
    JUMP_TRACK.set(f.id, tr);
  }
  return tr;
}
function updateJumpTrack(f: MatchState["fighters"][number]): void {
  const tr = jumpTrack(f);
  const now = nowMs();
  // 地上ジャンプの離陸: jumpSquat を見た直後の grounded→空中遷移で検出する。
  // 小ジャンプかどうかは jumpBoostEndVy で判定する (エンジンが離陸時に
  // startJumpBoost で立てる値 = |vy| × √0.45。フル = 0.671×|jumpVel|、
  // 小 = 0.671×|jumpVel|×mult。mult 最大 0.816 (カズヤ) の小 = 0.547 のため、
  // しきい値は 0.61×|jumpVel|。GRAVITY を使わず jumpVel だけで決まる)。
  if (f.jumpSquat > 0) tr.sawJumpSquat = true;
  if (tr.prevGrounded && !f.grounded) {
    if (tr.sawJumpSquat) {
      const ch = getCharacter(f.charId);
      const jv = Math.abs(ch.jumpVel ?? -300);
      tr.shortHop = f.jumpBoostEndVy < 0.61 * jv;
    }
    tr.sawJumpSquat = false;
  }
  if (f.grounded) {
    tr.shortHop = false;
    tr.djAirT = -1;
    tr.wjAirT = -1;
    tr.sawJumpSquat = false;
    // 着地ラグの開始: 空中→地上遷移の瞬間に landingLag が立っていれば記録する。
    // (起き上がり・フライングスラムの landingLag は地上で立つため記録しない。
    // landlag フォルダは着地のしゃがみ姿勢のため。)
    if (!tr.prevGrounded && f.landingLag > 0) tr.landAt = now;
  }
  // 二段ジャンプ: 空中で jumpsLeft が減った瞬間の airT を記録する。
  // (地上ジャンプの離陸で jumpsLeft が変わる場合があるため、すでに空中に
  // いたときの減少だけを拾う。DK の担ぎジャンプは jumpsLeft が 0 になるが、
  // 離陸と同時のためここでは拾わない。)
  if (!f.grounded && !tr.prevGrounded && f.jumpsLeft < tr.lastJumpsLeft) tr.djAirT = f.airT;
  // 壁ジャンプ: wallJumps が増えた瞬間の airT を記録する。
  if (f.wallJumps > tr.lastWallJumps) tr.wjAirT = f.airT;
  // 着地ラグが切れたら開始時刻も消す (古い landAt で起き上がり時に
  // landlag が出るのを防ぐ)。
  if (f.landingLag <= 0) tr.landAt = 0;
  // 振り向き: 地上で facing が反転した瞬間を記録する。
  if (f.grounded && f.facing !== tr.lastFacing) tr.turnAt = now;
  tr.prevGrounded = f.grounded;
  tr.lastJumpsLeft = f.jumpsLeft;
  tr.lastWallJumps = f.wallJumps;
  tr.lastFacing = f.facing;
  // 移動距離メーター (V-FR6): ワールド座標 x をそのまま位相に使うと左向きで
  // サイクルが逆再生になるため、地上での累積移動距離で位相を取る。
  // 1フレーム 120px 超の跳びはテレポート (リスポーン等) として無視する。
  if (f.grounded) {
    const dx = f.x - tr.lastX;
    if (Math.abs(dx) <= 120) tr.dist += Math.abs(dx);
  }
  tr.lastX = f.x;
}
// フォルダの manifest が読み込み済みで存在するか (404 済み・未読み込みは false)。
// fighterFrameFor が絵を出せる状態と一致する (2D・3D の係数と表示の一致用)。
function hasFrameFolder(charId: CharacterId, move: string): boolean {
  return FRAME_MANIFEST_CACHE.get(`${charId}/${move}`) != null;
}
// 待機呼吸: idle フォルダのコマを 0.6 秒ごとに循環させる。
// 1 枚しかないキャラ (steve) は 1 枚目が常に選ばれる。
// DRAWP-T1 (重さ改善 2026-11-27): 待機コマは 600ms ごとにしか変わらない。
// 旧は毎フレーム manifest 取得 + エントリ走査 + 画像取得を繰り返していた (実測 ~4μs/回)。
// (charId, コマ番号) で引く。画像は complete のものだけ返す (未読込時は従来通り null)。
const IDLE_FRAME_MEMO = new Map<string, FighterFrameImage | null>();
// DRAWP-T1 (2026-11-27 追記): manifest オブジェクトの同一性だけ覚える。
// loadFighterFrameManifest はヒット時も framePinMove / frameTouchMove /
// fetchFighterFrameImages (全コマ走査) を毎回走らせるため、memo ヒット時は
// それを呼ばず、FRAME_MANIFEST_CACHE の Map.get 1回で同一性だけ確認する。
// idle は FRAME_PINNED_STATE_MOVES に入り pin は永続のため、touch を
// 省いても追放されない。manifest が無い・差し替わった時だけ旧経路を通る。
const IDLE_FRAME_MAN = new Map<string, FighterFrameManifest | null>();
function idleFrame(charId: CharacterId): FighterFrameImage | null {
  const man = FRAME_MANIFEST_CACHE.get(`${charId}/idle`) ?? null;
  if (man && man === IDLE_FRAME_MAN.get(charId)) {
    const n = man.frames.length ? man.frames.length : 1;
    const idx = 1 + Math.floor(nowMs() / 600) % n;
    const key = `${charId}:${idx}`;
    const hit = IDLE_FRAME_MEMO.get(key);
    if (hit !== undefined) {
      if (hit && (!hit.img.complete || hit.img.naturalWidth === 0)) IDLE_FRAME_MEMO.delete(key);
      else return hit;
    }
  }
  const manifest = loadFighterFrameManifest(charId, FRAME_STATE_NAME["idle"] ?? "idle");
  IDLE_FRAME_MAN.set(charId, manifest);
  const n = manifest && manifest.frames.length ? manifest.frames.length : 1;
  const idx = 1 + Math.floor(nowMs() / 600) % n;
  const key = `${charId}:${idx}`;
  const hit = IDLE_FRAME_MEMO.get(key);
  if (hit !== undefined) {
    if (hit && (!hit.img.complete || hit.img.naturalWidth === 0)) IDLE_FRAME_MEMO.delete(key);
    else return hit;
  }
  const img = getFighterFrameByFolder(charId, "idle", idx);
  if (img) {
    if (IDLE_FRAME_MEMO.size > 512) IDLE_FRAME_MEMO.clear();
    IDLE_FRAME_MEMO.set(key, img);
  }
  return img;
}
// ファイターの今のフレーム絵 (なければ待機フレーム → それも無ければ null → ベクター描画)。
// 攻撃中は技のコマ、基本状態は状態のコマ (V-FR1)。196K: 試合中に公式レンダー
// (宣材写真) は使わないため、フレームが無い場合は待機フレームにフォールバックする。
function fighterFrameFor(f: MatchState["fighters"][number]): FighterFrameImage | null {
  // 196Z3 UI: ジャンプ・着地・振り向き・壁ジャンプの開始時刻を記録する。
  updateJumpTrack(f);
  if (f.attack) {
    const gameFrame = Math.floor(f.attack.t * 60) + 1;
    // カズヤ弱 10連 (K-JAB10): 連段ごとに jab/<段> フォルダを読む。段フォルダが
    // 無い・未読込の場合は従来の jab フォルダへフォールバックする (他キャラ・
    // 他段は従来通りで、追加の fetch はカズヤの弱中のみ)。
    if (f.attack.kind === "jab" && f.charId === "kazuya" && f.jabStage >= 1) {
      const staged = getFighterFrameByFolderName(f.charId, `jab/${f.jabStage}`, gameFrame);
      if (staged) return staged;
    }
    // 196K: 技のフレームが無い場合は待機フレームにフォールバック (レンダーにはしない)。
    return getFighterFrame(f.charId, f.attack.kind, gameFrame) ?? idleFrame(f.charId);
  }
  // DK ジャイアントパンチため (V-DK-NB): ため中は neutralB F19 (拳を顔の横に
  // 構えた姿勢) の絵を出す。旧は待機フレームで、ためているのに立っているだけに
  // 見えた。ため量で絵は変わらない (本家も構えは同じで腕の光・大きさが変わる。
  // 光はためオーラ側で描く)。絵がなければ素通りして待機にフォールバックする。
  if (f.punchCharging) {
    // DK-NB-CHARGE (フレーム促進 2026-11-22): ため量 0..1 (110F でフル) を
    // 11 段階に分け、neutralB の段階フレーム f101..f111 を出す。段階が欠けて
    // いる箇所 (4・5・10 段: Diddy 混入のため抽出不可) は frameEntryFor が
    // 直前の段階のフレームを選ぶ (姿勢を保持する) ので補完は不要。絵が無ければ
    // 従来通り F19 にフォールバックする。
    const stage = Math.min(11, Math.floor((f.punchCharge ?? 0) * 11) + 1);
    const staged = getFighterFrame(f.charId, "neutralB", 100 + stage);
    if (staged) return staged;
    const pc = getFighterFrame(f.charId, "neutralB", 19);
    if (pc) return pc;
  }
  // V-FR5: 投げ (Team F 2026-12-08): 投げモーション中は絵を出さず、ベクターの
  // 投げポーズ (drawFighter の interpThrowPose キーフレーム) で描く。
  // 投げフォルダは被害者混じりのため投げ手として使えない (実測: mario/fthrow
  // F13・uthrow F18 はクッパ単体、fox/fthrow F1 は投げ手＋被害者の2人分、
  // krool/fthrow F1 は投げ手＋被害者)。出すと別キャラ・2人分が表示される。
  // 投げフォルダの再抽出 (投げ手のみ) が済んだら throwAnim の絵を復帰すること。
  // 被害者はエンジンの投げ弧 (grabbedBy 経路) の位置にしゃがみ絵で描かれる。
  // null を返すと 2D はベクター、3D は待機絵のフォールバックになる。
  if (f.throwAnim) return null;
  // V-FR5: つかみ中 (相手を掴んでいる)。パンメル直後はつかみ攻撃の姿勢、
  // それ以外はつかみの姿勢。つかみの発生 (grabStartup)・持続 (grabActive)
  // 中もつかみの姿勢 (腕を伸ばす)。空振り後隙 (grabWhiff) は腕が戻るため
  // つかみの姿勢は出さない (待機にフォールバック)。
  if (f.grabbing != null) {
    if (justPummeled(f)) {
      const pm = getFighterFrame(f.charId, "pummel", 1);
      if (pm) return pm;
    }
    return getFighterFrame(f.charId, "grab", 1) ?? idleFrame(f.charId);
  }
  // 掴まれている側 (C-THROW-2): 担がれ・抱えられた姿勢。専用フォルダはないため
  // しゃがみ (コンパクトに丸まった姿勢) で代用する。旧は待機フレーム (立った
  // 姿勢) が出て、掴まれているのに立っているように見えた。
  if (f.grabbedBy != null) return getFighterFrameByFolder(f.charId, "crouch", 1) ?? idleFrame(f.charId);
  if (f.grabStartup > 0 || f.grabActive > 0) return getFighterFrame(f.charId, "grab", 1) ?? idleFrame(f.charId);
  // 崖つかまり・シールド・ジャンプスクワット・しゃがみ (1枚絵)。
  // DRAWP-T1-9item4: 崖フォルダがない 18 キャラは null を返し、ベクターの
  // ぶら下がりポーズ (pose === "ledge": 両手を上げ・体を反らせる) を出す。
  // 旧はしゃがみ絵で代用していたが、崖でしゃがんだ姿勢に見えて不自然だった
  // (V-A6 の代用は待機よりマシだったが、ぶら下がりには見えない)。
  // V-2409-NEW1: 崖上がり中は前半だけぶら下がり絵を残す (縁に手を掛けた姿勢)。
  // 後半は立ち絵へ。崖絵があるキャラ (マリオ・カズヤ) は従来通り崖絵を使う。
  const climbPForFrame = ledgeClimbProgress(f);
  if (climbPForFrame >= 0 && climbPForFrame < 0.5) return getFighterFrameByFolder(f.charId, "ledge", 1);
  // V-2417-NEW2: 崖ロール・崖攻撃の登り前半もぶら下がり絵を残す (通常上がりと同じ流儀)。
  const riseForFrame = ledgeRiseProgress(f);
  if (riseForFrame != null && riseForFrame.p < 0.5) return getFighterFrameByFolder(f.charId, "ledge", 1);

  if (f.ledge) return getFighterFrameByFolder(f.charId, "ledge", 1);
  if (f.shielding) return getFighterFrameByFolder(f.charId, "shield", 1) ?? idleFrame(f.charId);
  if (f.jumpSquat > 0) return getFighterFrameByFolder(f.charId, "jumpsquat", 1) ?? idleFrame(f.charId);
  // 着地ラグ (196Z3 UI): 着地直後のしゃがみ姿勢 (landlag フォルダは 23F)。
  // 起き上がり・フライングスラムの landingLag には出さない (updateJumpTrack
  // が着地遷移のときだけ landAt を記録する)。フォルダがないキャラは素通り。
  if (f.grounded && f.landingLag > 0) {
    const tr = jumpTrack(f);
    if (tr.landAt > 0) {
      const gf = Math.floor((nowMs() - tr.landAt) / (1000 / 60)) + 1;
      const lagImg = getFighterFrameByFolder(f.charId, "landlag", gf);
      if (lagImg) return lagImg;
    }
  }
  const crouching = f.grounded && f.prevDown && f.hitstun <= 0 && !f.attack && !f.dodge && !f.shielding && Math.abs(f.vx) < 30;
  if (crouching) return getFighterFrameByFolder(f.charId, "crouch", 1) ?? idleFrame(f.charId);
  // 台降り・空中回避・無力・急降下・上昇・落下 (空中の経過Fで1ショット)。
  const airFrame = Math.floor(f.airT * 60) + 1;
  // 吹っ飛び描画: 空中で被弾中 (hitstun > 0) はタンブル／無力と同じく helpless
  // フォルダを優先する。旧は fullhop/airdrift (上昇・落下の絵) が出て、被弾して
  // いるのにジャンプしているように見えた。攻撃中は先頭の技分岐で返るためここに
  // は来ない。フォルダが無いキャラは idle にフォールバックする (壊れない)。
  // dropThrough / 空中回避より前に置く (被弾で dodge は消えないため、空中回避
  // の絵が被弾中に残るエッジも塞ぐ)。
  if (!f.grounded && f.hitstun > 0) return getFighterFrameByFolder(f.charId, "helpless", airFrame) ?? idleFrame(f.charId);
  if (f.dropThrough > 0) return getFighterFrameByFolder(f.charId, "platdrop", airFrame) ?? idleFrame(f.charId);
  if (f.dodge?.kind === "air") return getFighterFrameByFolder(f.charId, "airdodge", Math.floor(f.dodge.t * 60) + 1) ?? idleFrame(f.charId);
  if (!f.grounded) {
    if (f.helpless || f.tumble) return getFighterFrameByFolder(f.charId, "helpless", airFrame) ?? idleFrame(f.charId);
    if (f.fastFall) return getFighterFrameByFolder(f.charId, "fastfall", airFrame) ?? idleFrame(f.charId);
    if (f.vy < 0) {
      const tr = jumpTrack(f);
      // 壁ジャンプ (196Z3 UI): wallJumps の増加から 51F。蹴り出し＋空中＋2 回目上昇。
      if (tr.wjAirT >= 0) {
        const gf = Math.floor((f.airT - tr.wjAirT) * 60) + 1;
        if (gf <= 51) {
          const wjImg = getFighterFrameByFolder(f.charId, "walljump", gf);
          if (wjImg) return wjImg;
        }
      }
      // 二段ジャンプ (196Z3 UI): jumpsLeft の減少から 30F。反転フリップ本体。
      if (tr.djAirT >= 0) {
        const gf = Math.floor((f.airT - tr.djAirT) * 60) + 1;
        if (gf <= 30) {
          const djImg = getFighterFrameByFolder(f.charId, "doublejump", gf);
          if (djImg) return djImg;
        }
      }
      // ショートホップ (196Z3 UI): 離陸が小ジャンプだった場合の 16F。
      // フォルダは上昇アークのみ (airFrame = 離陸からの経過F)。
      if (tr.shortHop) {
        const shImg = getFighterFrameByFolder(f.charId, "shorthop", airFrame);
        if (shImg) return shImg;
      }
      return getFighterFrameByFolder(f.charId, "fullhop", airFrame) ?? idleFrame(f.charId);
    }
    return getFighterFrameByFolder(f.charId, "airdrift", airFrame) ?? idleFrame(f.charId);
  }
  // 振り向き (196Z3 UI): 地上で向きが反転してから 12F。49F のトレースを
  // 4 倍速で再生する (本家の振り向きは ~6〜12F。動画はゆっくりした振り向き
  // のため圧縮する)。被弾・着地ラグ・回避中は出さない。フォルダがない
  // キャラは素通りして通常の地上移動へ。
  {
    const tr = jumpTrack(f);
    if (f.grounded && tr.turnAt > 0 && f.hitstun <= 0 && f.landingLag <= 0 && !f.dodge) {
      const el = (nowMs() - tr.turnAt) / (1000 / 60);
      if (el < 12) {
        const gf = Math.min(49, Math.floor(el * 4) + 1);
        const taImg = getFighterFrameByFolder(f.charId, "turnaround", gf);
        if (taImg) return taImg;
      }
    }
  }
  // 地上移動 (移動距離で循環。止まれば足も止まる)。
  const speed = Math.abs(f.vx);
  if (speed > 30) {
    const ch = getCharacter(f.charId);
    const walkMax = 410 * ch.walkSpeed;
    const runMax = 410 * ch.runSpeed;
    const runFrac = Math.min(1, Math.max(0, (speed - walkMax) / Math.max(1, runMax - walkMax)));
    // 速度で歩き/走りを決める。f.dashing は地上移動 0.1 秒で true になる
    // 「移動中」フラグなので、歩きでも true になりダッシュ/走りフレームが
    // 選ばれてしまう (後退時の歩きがダッシュに見える原因)。runFrac (速度比)
    // で判定し、走り速度のときだけ初速ダッシュ (0.35s) → 走りの区別をする。
    const key = runFrac > 0.5 ? (f.runT > 0.35 ? "run" : "dash") : "walk";
    // V-FR6: 位相は累積移動距離から取る (f.x だと左向きで逆再生になる)。
    const phase = jumpTrack(f).dist / fighterStridePx(f.charId, key);
    // フォールバック (V-FR4): walk/dash のフォルダがないキャラ (マリオ以外
    // 13キャラ) は run のコマで代用する。run がなければ null → レンダー。
    // 読み込み中 (画像未到着) でも run を出すので、走り始めの 0.35 秒が
    // 静止画にならない (ダッシュが「途中から反映」になる原因だった)。
    // 位相は移動距離ベースなので、歩き速度なら run の循環も歩きの速さになる。
    // runT 0.35 秒の dash→run 切替も run フォルダで連続する (見た目の段差なし)。
    const img = getFighterStateFrame(f.charId, key, phase);
    if (img) return img;
    if (key !== "run") {
      const runImg = getFighterStateFrame(f.charId, "run", jumpTrack(f).dist / fighterStridePx(f.charId, "run"));
      if (runImg) return runImg;
    }
    // 196K: run も無ければ待機フレーム (レンダーにはしない)。
    return idleFrame(f.charId);
  }
  // 待機 (1枚絵)。
  return idleFrame(f.charId);
}
// fighterFrameFor が選んだ絵のフォルダ／技キー (2D・3D のポーズ別高さ係数用)。
// fighterFrameFor と同じ分岐でフォルダ名だけ返す。絵が無くてもキーを返す
// (係数だけ使うため)。ただし新フォルダ (shorthop/doublejump/landlag/
// turnaround/walljump) は manifest が無いキャラでは従来のキーに落とす
// (hasFrameFolder。2D の表示と 3D の係数を一致させるため)。
// fighterFrameFor を呼んだ直後に呼ぶこと (ジャンプ等の開始時刻は
// fighterFrameFor 内の updateJumpTrack が記録する)。
function fighterFramePoseFor(f: MatchState["fighters"][number]): string | null {
  if (f.attack) return FRAME_MOVE_NAME[f.attack.kind] ?? null;
  // DK ジャイアントパンチため (V-DK-NB): 3D のポーズ高さ係数を neutralB に合わせる。
  if (f.punchCharging) return "neutralB";
  if (f.throwAnim) {
    const gameFrame = Math.floor(f.throwAnim.t * 60) + 1;
    if (gameFrame < f.throwAnim.releaseF) return "grab";
    const dir = f.throwAnim.dir;
    return dir === "f" ? "fthrow" : dir === "b" ? "bthrow" : dir === "u" ? "uthrow" : "dthrow";
  }
  if (f.grabbing != null) return "grab";
  // 掴まれている側 (Team F 2026-12-08): fighterFrameFor がしゃがみ絵を返すので
  // 高さ係数も "crouch" (キャラ別 0.6 前後) に合わせる。旧はここを素通りして
  // 末尾の "idle" (1.0) になり、丸まった被害者が立ちと同じ高さで描かれていた。
  if (f.grabbedBy != null) return "crouch";
  if (f.grabStartup > 0 || f.grabActive > 0) return "grab";
  if (f.ledge) return "ledge";
  // V-2409-NEW1: 崖上がり中は前半だけ "ledge" (ぶら下がり絵の高さ係数) を返す。
  if (ledgeClimbProgress(f) >= 0 && ledgeClimbProgress(f) < 0.5) return "ledge";
  // V-2417-NEW2: 崖ロール・崖攻撃の登り前半も "ledge" (通常上がりと同じ流儀)。
  const riseForPose = ledgeRiseProgress(f);
  if (riseForPose != null && riseForPose.p < 0.5) return "ledge";

  if (f.shielding) return "shield";
  if (f.jumpSquat > 0) return "jumpsquat";
  const tr = jumpTrack(f);
  if (f.grounded && f.landingLag > 0 && tr.landAt > 0 && hasFrameFolder(f.charId, "landlag")) return "landlag";
  const crouching = f.grounded && f.prevDown && f.hitstun <= 0 && !f.attack && !f.dodge && !f.shielding && Math.abs(f.vx) < 30;
  if (crouching) return "crouch";
  if (f.grounded && tr.turnAt > 0 && f.hitstun <= 0 && f.landingLag <= 0 && !f.dodge) {
    const el = (nowMs() - tr.turnAt) / (1000 / 60);
    if (el < 12 && hasFrameFolder(f.charId, "turnaround")) return "turnaround";
  }
  // 吹っ飛び描画 (fighterFrameFor と同じ分岐。2D・3D のポーズ別高さ係数用):
  // 空中で被弾中は helpless を優先する。
  if (!f.grounded && f.hitstun > 0) return "helpless";
  if (f.dropThrough > 0) return "platdrop";
  if (f.dodge?.kind === "air") return "airdodge";
  if (!f.grounded) {
    if (f.helpless || f.tumble) return "helpless";
    if (f.fastFall) return "fastfall";
    if (f.vy < 0) {
      if (tr.wjAirT >= 0 && Math.floor((f.airT - tr.wjAirT) * 60) + 1 <= 51 && hasFrameFolder(f.charId, "walljump")) return "walljump";
      if (tr.djAirT >= 0 && Math.floor((f.airT - tr.djAirT) * 60) + 1 <= 30 && hasFrameFolder(f.charId, "doublejump")) return "doublejump";
      if (tr.shortHop && hasFrameFolder(f.charId, "shorthop")) return "shorthop";
      return "fullhop";
    }
    return "airdrift";
  }
  const speed = Math.abs(f.vx);
  if (speed > 30) {
    const ch = getCharacter(f.charId);
    const walkMax = 410 * ch.walkSpeed;
    const runMax = 410 * ch.runSpeed;
    const runFrac = Math.min(1, Math.max(0, (speed - walkMax) / Math.max(1, runMax - walkMax)));
    return runFrac > 0.5 ? (f.runT > 0.35 ? "run" : "dash") : "walk";
  }
  return "idle";
}
// 対戦開始時に選んだキャラの全技の manifest を先読みする (2026-11-24
// フレーム読み込み班)。旧は攻撃 5 技 + 基本 19 種だけで、スマッシュ・
// チルト・必殺技・空中技・投げ (18 技) は初回使用時に manifest fetch →
// 全フレーム fetch → デコード待ちで待機ポーズになっていた。manifest は
// 数 KB のため全技分を読んでも軽い。各技の本体は先頭 6 コマだけ先に読み、
// 残りはバックグラウンドで 12 コマずつ段階取得する (間引きではなく順序
// 変更。platdrop 208F / dash 173F / airdrift 125F の動画ダンプを一気に
// 読まないため)。頻出の基本状態 (idle/walk/run/dash) は pin して追放しない。
// キャラ選択の確定時点でも呼ぶ (FighterGame の select 時 effect、
// FighterOnline の selectOnlineChar)。試合開始時の 3.2 秒カウントダウン
// だけでは全技の先頭コマを読み切れないため。
// G-LOAD (2026-12-08 Team G): 基本状態 (idle/walk/run/dash 等) とスマッシュを先に読む。
// 試合開始直後に要る絵が、攻撃技 35 個の manifest + 先頭 6 コマの後ろに並んで遅れるのを
// 防ぐ (読む総量は同じ。順序だけ変えるため描画・挙動は変わらない)。
const FRAME_PRELOAD_MOVES: string[] = [
  ...Object.values(FRAME_STATE_NAME),
  "fsmash",
  "usmash",
  "dsmash",
  ...Object.values(FRAME_MOVE_NAME),
].filter((v, i, a): v is string => typeof v === "string" && a.indexOf(v) === i);
function preloadFighterFrames(charId: CharacterId): void {
  framePinChar(charId);
  for (const move of FRAME_PRELOAD_MOVES) {
    if (FRAME_PINNED_STATE_MOVES.includes(move)) framePinMove(`${charId}/${move}`);
    loadFighterFrameManifest(charId, move, { firstN: FRAME_PRELOAD_FIRST_N });
  }
}

// ===== リザルト・リプレイ (138) =====
const READY_TO_FIGHT_LABEL = "READY TO FIGHT!";
// カウントダウン表示 (3.2秒 → 3・2・1、0 → GO!)。本家と同じしきい値。
function countdownDisplay(countdown: number, goTimer: number): string | null {
  if (countdown > 0) return countdown > 2.2 ? "3" : countdown > 1.2 ? "2" : "1";
  if (goTimer > 0) return "GO!";
  return null;
}

// V-2106-2: カウントダウン中に左上に流れている曲名を出す (本家「Match timer」)。
// ファイターに BGM/曲システムはなく、サイト共通プレイヤーの現在曲を読む。
// 再生中でなければ表示しない (曲名の捏造はしない)。
function currentTrackLabel(): string | null {
  try {
    const st = getIllitPlayerState();
    if (!st.playing || !st.songId) return null;
    const song = ALL_BGM_SONGS.find((s) => s.id === st.songId);
    return song ? `♪ ${song.title}` : null;
  } catch { return null; }
}

// V-2106-11: アピールの定型文 (本家: 試合開始時と結果画面で定型文が出る)。
// xcord 独自の文言 (本家の文言の直写しではない)。試合ごとに回転する。
const TAUNT_MESSAGES_START = [
  "よろしくお願いします!",
  "いくぞ!",
  "負けないぞ!",
  "楽しもう!",
];
// V-0106-NEW8: 結果画面の勝者セリフ (旧 TAUNT_MESSAGES_RESULT) は本家にないため削除。
// O-BGM: オンライン対戦の通知音 (WebAudio の短いビープ。控えめに)。
// クリックゲームと同じく派手な演出は避け、短い正弦波だけにする。
// 音が出なくても対戦は続ける (失敗は握りつぶす)。
let fighterOnlineAudioCtx: AudioContext | null = null;
function fighterOnlineBeep(freq: number, durSec: number, delaySec = 0, vol = 0.08) {
  if (typeof window === "undefined") return;
  try {
    fighterOnlineAudioCtx ??= new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    const ctx = fighterOnlineAudioCtx;
    if (ctx.state === "suspended") void ctx.resume();
    const t0 = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + durSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + durSec + 0.05);
  } catch { /* noop */ }
}
// ===== オンライン対戦の効果音 (fighterSounds / fighterCharSounds 経由) =====
// 描画タイミング (rAF) で鳴らす。サーバーからの確定は待たない (遅延分だけ
// 音が遅れるのを避ける)。30Hz スナップショットのため、同じ kind は 30ms
// 以内の重複を間引く。音が出ない環境・モジュール未到着でも例外を出さない。
const onlineSfxLastAt = new Map<string, number>();
function playOnlineSfx(kind: FighterSfxKind): void {
  if (typeof window === "undefined") return;
  try {
    if (isFighterMuted()) return;
    const now = performance.now();
    const last = onlineSfxLastAt.get(kind);
    if (last !== undefined && now - last < 30) return;
    onlineSfxLastAt.set(kind, now);
    playFighterSfx(kind);
  } catch { /* 音が出なくても対戦は続ける */ }
}
function playOnlineCharSfx(charId: string, move: string): void {
  if (typeof window === "undefined") return;
  try {
    if (isFighterMuted()) return;
    const key = `char:${charId}:${move}`;
    const now = performance.now();
    const last = onlineSfxLastAt.get(key);
    if (last !== undefined && now - last < 30) return;
    onlineSfxLastAt.set(key, now);
    playCharSfx(charId, move);
  } catch { /* 音が出なくても対戦は続ける */ }
}
// サウンド用の前フレームのファイター状態 (立ち上がり検出用)。
type FighterSoundTrack = {
  grounded: boolean; vy: number; jumpsLeft: number;
  shield: number; shieldBreak: number; techFlash: number; flyWhistleT: number;
  footstools: number; dodgeKind: "spot" | "roll" | "air" | null;
  grabbing: number | null; grabbedBy: number | null;
  attackKind: AttackKind | null;
  ledge: boolean;
};
function snapshotFighterSoundTrack(f: MatchState["fighters"][number]): FighterSoundTrack {
  return {
    grounded: f.grounded, vy: f.vy, jumpsLeft: f.jumpsLeft,
    shield: f.shield, shieldBreak: f.shieldBreak, techFlash: f.techFlash, flyWhistleT: f.flyWhistleT,
    footstools: f.footstools, dodgeKind: f.dodge ? f.dodge.kind : null,
    grabbing: f.grabbing, grabbedBy: f.grabbedBy,
    attackKind: f.attack ? f.attack.kind : null,
    ledge: f.ledge != null,
  };
}
// 順位: 残ストック → KO数 → 与ダメージの順 (本家の厳密な規則は未確認のため暫定)。
function fighterResultRank(a: { stocks: number; kos: number; dealt: number }, b: { stocks: number; kos: number; dealt: number }): number {
  if (b.stocks !== a.stocks) return b.stocks - a.stocks;
  if (b.kos !== a.kos) return b.kos - a.kos;
  return b.dealt - a.dealt;
}
// エンジンが追加するフィールド (未追加でも動くよう any 経由で読む)。
function engineExtra(m: MatchState): {
  sds: [number, number];
  recording: boolean;
  replayFrames: Array<{ a: FighterInput; b: FighterInput; n: number }>;
} {
  const x = m as unknown as {
    sds?: [number, number];
    recording?: boolean;
    replayFrames?: Array<{ a: FighterInput; b: FighterInput; n: number }>;
  };
  return { sds: x.sds ?? [0, 0], recording: x.recording ?? false, replayFrames: x.replayFrames ?? [] };
}
// --- リプレイ v1 (ローカル・ソロ/CPU戦のみ。オンラインは v2) ---
// 入力 10bit のビットパック: left/right/jump/attack/down/shield/up/special/grab/taunt。
const REPLAY_INPUT_BITS = ["left", "right", "jump", "attack", "down", "shield", "up", "special", "grab", "taunt"] as const;
function packFighterInput(input: FighterInput): number {
  let n = 0;
  for (let i = 0; i < REPLAY_INPUT_BITS.length; i++) {
    if ((input as unknown as Record<string, unknown>)[REPLAY_INPUT_BITS[i]]) n |= 1 << i;
  }
  return n;
}
function unpackFighterInput(n: number): FighterInput {
  const out: FighterInput = { left: false, right: false, jump: false, attack: false, down: false, shield: false, up: false, special: false, grab: false, taunt: false };
  for (let i = 0; i < REPLAY_INPUT_BITS.length; i++) {
    if (n & (1 << i)) (out as unknown as Record<string, boolean>)[REPLAY_INPUT_BITS[i]] = true;
  }
  return out;
}
type FighterReplayFrame = { i1: number; i2: number; n: number };
type FighterReplay = {
  version: string; mode: "cpu" | "two"; stageId: string;
  p1Char: CharacterId; p2Char: CharacterId; p1Name: string; p2Name: string;
  stocks: number; timeLimit: number; v1Mult: boolean; cpuLevel?: number;
  createdAt: string; durationTicks: number;
  result: { winner: number | null; kos: [number, number]; koCount: [number, number]; sd: [number, number]; dealt: [number, number]; taken: [number, number]; fightTime: number };
  frames: FighterReplayFrame[];
};
const REPLAY_STORAGE_KEY = "xcord.replays.v1";
const REPLAY_MAX_SAVED = 10;
const REPLAY_VERSION = "138";
function loadReplays(): FighterReplay[] {
  try {
    const raw = localStorage.getItem(REPLAY_STORAGE_KEY);
    if (!raw) return [];
    const arr: unknown = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as FighterReplay[]) : [];
  } catch { return []; }
}
function saveReplay(replay: FighterReplay): FighterReplay[] {
  const list = loadReplays();
  list.unshift(replay);
  const trimmed = list.slice(0, REPLAY_MAX_SAVED);
  try { localStorage.setItem(REPLAY_STORAGE_KEY, JSON.stringify(trimmed)); } catch { /* 容量不足時は保存しない */ }
  return trimmed;
}
function deleteReplay(createdAt: string): FighterReplay[] {
  const list = loadReplays().filter((r) => r.createdAt !== createdAt);
  try { localStorage.setItem(REPLAY_STORAGE_KEY, JSON.stringify(list)); } catch { /* ignore */ }
  return list;
}
function replayDurationTicks(replay: FighterReplay): number {
  return replay.frames.reduce((s, f) => s + f.n, 0);
}
// リプレイ再生: 記録された1呼び出し分 (入力ペア + nティック) を正確に再現する。
// slowmoT がある間は stepMatch が dt を 0.35 倍するため、残りティック数が
// 進むまで繰り返し呼ぶ (ティック数さえ合えばゲーム状態は完全に一致する。
// 決着 KO 時の slowmo は試合終了直後のみ、ファルコンパンチは 0.35 秒だけ)。
function stepReplayFrame(m: MatchState, i1: FighterInput, i2: FighterInput, n: number): void {
  let remaining = n;
  for (let guard = 0; guard < 8 && remaining > 0 && !m.over; guard++) {
    const scale = m.slowmoT > 0 ? 0.35 : 1;
    const stepped = stepMatch(m, (remaining * 1000) / 120 / scale, [i1, i2]);
    if (stepped <= 0) break;
    remaining -= stepped;
  }
}


// レンダー画像の目の位置 (§37: 瞬き用)。公式レンダーから実測した値
// (66 単位の描画空間。x = 両目の中点、y、w = 目の間隔。画像は 66 単位で
// 描かれるため、画像の中心が (0,0)。スティーブは 375×512 のため幅だけ
// 48.3 単位で測ってある。サムスはバイザーのため目がなく、瞬きしない)。
const RENDER_EYE_POS: Record<string, { x: number; y: number; w: number }> = {
  mario: { x: -18, y: -17, w: 7 },
  link: { x: 4, y: -19, w: 5 },
  pikachu: { x: -3, y: -8, w: 12 },
  kirby: { x: 5, y: -11, w: 8 },
  donkeyKong: { x: 2, y: -19, w: 6 },
  fox: { x: -2, y: -20, w: 6 },
  krool: { x: -16, y: -16, w: 9 },
  steve: { x: 2, y: -20, w: 7 },
  kazuya: { x: 3, y: -23, w: 4 },
  bowser: { x: -2, y: -26, w: 9 },
  ganondorf: { x: 1, y: -27, w: 5 },
  falcon: { x: 1, y: -21, w: 5 },
  marth: { x: 3, y: -20, w: 4 },
  yoshi: { x: 6, y: -23, w: 13 },
  sephiroth: { x: 0, y: -27, w: 2 },
  rob: { x: 15, y: -18, w: 8 },
  chrom: { x: -4, y: -27, w: 2 },
  littlemac: { x: -8, y: -26, w: 2 },
  joker: { x: -1, y: -26, w: 3 },
};
// 顔クロップの矩形 (§45: キャラ選択の顔アップ用)。RENDER_EYE_POS は
// drawCharacter の 66 単位空間での目の位置なので、レンダー画像の
// ピクセル座標に直す (ex = (ep.x/dw + 0.5)*W、ey = (ep.y/66 + 0.5)*H、
// 目の間隔 px = ep.w/66*H)。目の中心を中心に、目の間隔の 7 倍を一辺と
// する正方形で切り取る。目の間隔が広いキャラ (ピカチュウ・ヨッシー等)
// は 7 倍だと画像をはみ出すため、画像の 75% で頭打ちする (それでも
// 顔のアップになる)。サムスは目がないため、画像の上部中央 (頭部) を
// 切り取る。矩形は画像内にクランプする。
function faceCropRect(charId: CharacterId, img: HTMLImageElement): { sx: number; sy: number; s: number } {
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  const dw = 66 * (W / H);
  const ep = RENDER_EYE_POS[charId];
  let cx: number;
  let cy: number;
  let s: number;
  if (ep) {
    cx = (ep.x / dw + 0.5) * W;
    cy = (ep.y / 66 + 0.5) * H;
    s = Math.min((ep.w / 66) * H * 7, Math.min(W, H) * 0.75);
  } else {
    // サムス (バイザーで目なし): 画像の上部中央。
    cx = W / 2;
    cy = H * 0.18;
    s = H * 0.42;
  }
  s = Math.min(s, W, H);
  const sx = Math.min(Math.max(cx - s / 2, 0), W - s);
  const sy = Math.min(Math.max(cy - s / 2, 0), H - s);
  return { sx, sy, s };
}

// レンダー画像から顔クロップを canvas に描く (§45)。読めていない画像では
// false を返し、何も描かない (呼び出し側のフォールバックが残る)。
function drawRenderFace(ctx: Ctx, charId: CharacterId, size: number): boolean {
  const img = getFighterRender(charId);
  if (!img) return false;
  const { sx, sy, s } = faceCropRect(charId, img);
  ctx.drawImage(img, sx, sy, s, s, 0, 0, size, size);
  return true;
}

// 立ち幅 (V-RUN): 公式レンダーから実測したキャラの立ち姿の幅 (66 単位)。
// トレースの走りフレームは前傾・足の開きで幅が広いコマのため、立ち幅の 1.5 倍で
// 頭打ちする (実測: クルール走り中央値 150、DK 121、ピカチュウ 99、フォックス 91
// に対し立ち幅は約 60)。レンダーの不透明部分の幅を測った値。
const FRAME_STAND_W: Record<CharacterId, number> = {
  mario: 60.6, link: 56.7, pikachu: 48.2, kirby: 42.8, donkeyKong: 61.6,
  fox: 48.7, krool: 60.1, steve: 30.9, kazuya: 39.3, bowser: 62.6,
  ganondorf: 63.3, falcon: 57.1, marth: 59.2, yoshi: 47.4, samus: 44.2,
  sephiroth: 59.0, // 未実測・仮置き (マルス並み。公式レンダーの実測値で置き換えること)。
  rob: 59.4, // 実測値 (公式レンダー 512px の不透明幅 461px)。
  chrom: 51.0, // 実測値 (公式レンダー 512px の閾値処理後不透明幅 396px・α≥10。α>0 では 436px だが黒いフリンジを含む。検証班の指摘で修正)。
  littlemac: 44.8, // 実測値 (公式レンダー 512px の不透明幅 348px・α≥10。α>0 では 383px)。
  joker: 60.0, // 実測値 (公式レンダー 512px の不透明幅 466px・α≥10)。
};

// 影付きスプライトのキャッシュ (DRAWP-3): フレーム絵のドロップシャドウ
// (shadowBlur=4) を毎フレーム掛ける代わりに、影付きで一度だけオフスクリーンに
// 描いて drawImage する。事前レンダリングは従来と同一パラメータ
// (rgba(0,0,0,0.65) / blur 4 / offsetY 2)・同一の u 倍率で行うため見た目は
// 変わらない。カラーフィルタは事前レンダリングには含めず、描画時にメイン ctx
// の filter が掛かる (従来と同じ)。キャッシュは LRU で最大 8 枚
// (ファイター2人分 + 残像・カーゴ等の同時表示分に余裕を持たせた数)。
// 1枚あたり約 (66+16)×u ≒ 110×110px・約50KB なので上限でも 400KB 程度で
// 有界。フレームが変わったときだけ再レンダリングする。document が無い環境
// (fix-check ハーネス) では従来通り shadowBlur で直接描く。
// PERF (重さ対策 2026-12-07): 8 -> 96。歩行 32F・走り 13F・待機 3F の
// サイクルを 2 人分まかなう (48F x 2)。8 件では技を出すたびに待機コマが
// 追放され、影 (shadowBlur) の描き直しが毎フレーム起きていた。1 枚 ~40-90KB
// のため 96 枚でも ~4-9MB。grade filter 焼き込み分はキーで区別する。
const SHADOW_SPRITE_MAX = 96;
const SHADOW_SPRITE_PAD = 8; // blur 4 + offsetY 2 + 余白 2 (ローカル単位)
type ShadowSpriteEntry = { canvas: HTMLCanvasElement; w: number; h: number; x0: number; y0: number };
const shadowSpriteCache = new Map<string, ShadowSpriteEntry>();
const shadowSpriteImgIds = new WeakMap<object, number>();
let shadowSpriteNextId = 1;

/** 現在のフレーム絵の影付きスプライトを返す。未キャッシュなら影付きで
    オフスクリーンに描いて登録する。document が無い環境では null を返し、
    呼び出し側が従来通り shadowBlur で直接描く。 */
function shadowSpriteFor(img: HTMLImageElement, dw: number, dh: number, topY: number, u: number, filter = ""): ShadowSpriteEntry | null {
  if (typeof document === "undefined") return null;
  let id = shadowSpriteImgIds.get(img);
  if (id == null) {
    id = shadowSpriteNextId++;
    shadowSpriteImgIds.set(img, id);
  }
  const key = id + "|" + Math.round(dw * 100) + "|" + Math.round(dh * 100) + "|" + Math.round(topY * 100) + "|" + Math.round(u * 10000) + "|" + filter;
  const hit = shadowSpriteCache.get(key);
  if (hit) {
    // LRU: 使ったものを末尾へ。
    shadowSpriteCache.delete(key);
    shadowSpriteCache.set(key, hit);
    return hit;
  }
  const canvas = document.createElement("canvas");
  const w = Math.max(1, Math.ceil((dw + SHADOW_SPRITE_PAD * 2) * u));
  const h = Math.max(1, Math.ceil((dh + SHADOW_SPRITE_PAD * 2) * u));
  canvas.width = w;
  canvas.height = h;
  const bctx = canvas.getContext("2d");
  if (!bctx) return null;
  const x0 = -dw / 2 - SHADOW_SPRITE_PAD;
  const y0 = topY - SHADOW_SPRITE_PAD;
  bctx.scale(u, u);
  bctx.translate(-x0, -y0);
  bctx.shadowColor = "rgba(0,0,0,0.65)";
  bctx.shadowBlur = 4;
  bctx.shadowOffsetY = 2;
  // PERF (重さ対策 2026-12-07): grade filter (brightness/saturate) を
  // スプライト作成時に焼き込む。従来は毎フレーム ctx.filter 付きで描いており、
  // Chromium の filtered drawImage 低速パスに落ちていた。影も含めて同じ
  // filter 下で描くため画素は従来と同一 (brightness は合成と可換)。
  if (filter) bctx.filter = filter;
  bctx.drawImage(img, -dw / 2, topY, dw, dh);
  if (filter) bctx.filter = "none";
  const entry: ShadowSpriteEntry = { canvas, w: dw + SHADOW_SPRITE_PAD * 2, h: dh + SHADOW_SPRITE_PAD * 2, x0, y0 };
  shadowSpriteCache.set(key, entry);
  // 有界化: 上限を超えたら最も古いものから捨てる。
  while (shadowSpriteCache.size > SHADOW_SPRITE_MAX) {
    const oldest = shadowSpriteCache.keys().next().value;
    if (oldest === undefined) break;
    shadowSpriteCache.delete(oldest);
  }
  return entry;
}

// DRAWP-3: エフェクト配列の寿命切れ除去をインプレース圧縮で行い、毎フレームの
// .filter による新規配列アロケーションを除去する。順序・内容は .filter と同一。
function compactAlive<T extends { life: number }>(arr: T[]): T[] {
  let w = 0;
  for (let r = 0; r < arr.length; r++) {
    const it = arr[r]!;
    if (it.life > 0) arr[w++] = it;
  }
  arr.length = w;
  return arr;
}

// DRAWP-T1 (重さ改善 2026-11-27): fighterGradeFilter は毎フレーム同じ文字列を
// 組み立てていた。パレット無しの基本文字列を (キャラ, ステージ, 時間帯) で引き、
// パレット指定時だけ末尾に連結する (fighterGradeFilter と等価)。
const GRADE_FILTER_CACHE = new Map<string, string>();
function gradeFilterCached(charId: string, stageId: string, paletteFilter?: string, villageBand?: string | null): string {
  const key = `${charId}|${stageId}|${villageBand ?? ""}`;
  let base = GRADE_FILTER_CACHE.get(key);
  if (base === undefined) {
    base = fighterGradeFilter(charId, stageId, undefined, villageBand);
    if (GRADE_FILTER_CACHE.size > 1024) GRADE_FILTER_CACHE.clear();
    GRADE_FILTER_CACHE.set(key, base);
  }
  return paletteFilter ? `${base} ${paletteFilter}` : base;
}
// DRAWP-T1: HUD 用データ (steve/wing/rob/mac/joker) の等価判定。
// JSON.stringify だと毎回文字列を組み立てるため、2段までの浅い比較にする。
// steve.mats だけがネスト (7個の数値) で、他はフラットな数値・真偽値。
function sameHudData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a !== "object" || typeof b !== "object") return false;
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ka = Object.keys(ao);
  if (ka.length !== Object.keys(bo).length) return false;
  for (const k of ka) {
    const va = ao[k];
    const vb = bo[k];
    if (va === vb) continue;
    if (va != null && vb != null && typeof va === "object" && typeof vb === "object") {
      if (!sameHudData(va, vb)) return false;
      continue;
    }
    return false;
  }
  return true;
}
function drawCharacter(
  ctx: Ctx, charId: CharacterId, cx: number, cy: number, size: number,
  facing: 1 | -1, t: number, pose: FighterPose, anim: FighterAnim = IDLE_ANIM,
  extra?: { crown?: boolean; capeSway?: number; heldCrown?: boolean; heldBomb?: boolean; egg?: boolean; morphBall?: boolean; rollBall?: boolean; parryGlow?: boolean; frameImg?: FighterFrameImage | null; framePose?: string; colorFilter?: string; swallowing?: boolean; inhaling?: boolean; shocked?: boolean },
) {
  // swallowing/inhaling (K-36): 飲み込み中は体が膨らみ、吸い込み中は口を大きく開ける。
  const ch = getCharacter(charId);
  const c = ch.colors;
  const dizzy = pose === "dizzy";
  // V-1706-12 訂正: 渦巻き目はピカチュウ・カービィ限定 (本家 SmashWiki「Stun」)。
  // 他のキャラは気絶しても目が渦巻きにはならない。
  const dizzySwirl = dizzy && (charId === "pikachu" || charId === "kirby");
  // V-2201-NEW4: フィニッシュズーム中は被害者が驚いた顔になる (本家 SmashWiki
  // 「Special Zoom」: 通常の表情を上書きして驚いた表情になる)。
  const shocked = extra?.shocked ?? false;
  // マントの揺れ (クルール・ガノンドロフ): drawFighter が速度・空中・被弾から
  // 渡す揺れ量 (0 = 静止)。裾が sin でなびく。軽い描画 (裾の 2 点だけ揺らす)。
  const capeSway = extra?.capeSway ?? 0;
  const capeSwayX = Math.sin(t * 6) * capeSway;
  const capeSwayX2 = Math.sin(t * 6 + 1.3) * capeSway;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(facing, 1);
  const u = size / 66;
  ctx.scale(u, u);
  // カラー選択 (196F): キャラ別パレットの filter で色替えする。save/restore の
  // 内側なので描画後は自動で戻る (ベクター・レンダー・フレーム絵のすべてに掛かる)。
  if (extra?.colorFilter) ctx.filter = extra.colorFilter;
  // 1F フレーム絵 (V-FR3): トレース絵は本家のポーズそのまま出す。
  // ベクター用の傾き・伸縮・上下揺れはかけない。向き反転は上の scale で済み。
  // タンブル回転 (空中で体ごと回る本家の動き) だけは残す。
  const frameImg0 = extra?.frameImg;
  if (frameImg0 && frameImg0.img.complete && frameImg0.img.naturalWidth > 0) {
    // 待機の呼吸 (V-IDLE): フレーム絵は anim を無視していたため、立ち状態が
    // 完全な静止画に見えた。本家は立ち姿勢でも呼吸・重心の揺れがある。攻撃中は
    // V-FR3 の通りポーズを崩さない (攻撃の傾き・伸縮はかけない)。待機時のみ
    // 呼吸の上下・傾き・伸縮をかける (5 秒周期の待機モーションもここで見える)。
    if (pose === "idle") {
      ctx.translate(0, anim.bobY);
      ctx.rotate(anim.lean + anim.tumble);
      ctx.scale(anim.scaleX, anim.scaleY);
    } else {
      ctx.rotate(anim.tumble);
    }
    // 見やすさ (V-VIS1): フレーム絵にドロップシャドウ (シルエットの影) を付け、
    // 背景から浮かせる。本家はキャラに濃い輪郭があり背景は比較的おとなしい。
    // xcord は輪郭がなく背景に埋もれるため、影で縁取る。分岐末尾の restore() で戻る。
    // DRAWP-3: 影は shadowSpriteFor のキャッシュ済みスプライトから描く
    // (毎フレームの shadowBlur を掛けない)。キャッシュが使えない環境では
    // 従来通り shadowBlur で直接描く。スプライト描画時は shadowBlur を 0 に
    // して外側 (drawFighter の blur 14) の影が二重に掛からないようにする。
    let frameDw: number;
    let frameDh: number;
    let frameTopY: number;
    if (frameImg0.canvas > 0) {
      // 旧形式：512x512 正方形キャンバス（canvas あり）。
      const s0 = 66 / frameImg0.canvas;
      frameDw = 66;
      frameDh = 66;
      frameTopY = 33 - (frameImg0.canvas / 2 + frameImg0.feetOffsetY) * s0;
    } else {
      // トレース形式：タイトクロップ（canvas なし）。画像の高さを 66 に合わせ、
      // アスペクト比を保って描く。足は feetOffsetY（クロップ中心からのずれ）で +33 に合わせる。
      // 走りサイズ (V-RUN): トレースは前傾・足の開きで幅が広いコマを高さ 66 に
      // 正規化するため、走りだけ描画幅が立ちの 1.5〜2.5 倍に膨らむ (実測: クルール
      // 中央値 150、DK 121、ピカチュウ 99、フォックス 91 に対し立ち幅は約 60)。
      // 立ち幅の 1.5 倍で幅を頭打ちし、アスペクトを保って均一に縮小する (前傾は
      // 低くなるのが本家通り)。攻撃フレームはポーズが命なので頭打ちしない。
      const ih = frameImg0.img.naturalHeight;
      const iw = frameImg0.img.naturalWidth;
      const s0 = 66 / ih;
      // ポーズ別の高さ係数 (196Z3 §1.3 / P0): フレーム絵は全ポーズが高さ 66 に
      // 正規化されていたため、しゃがみ絵が立ちと同じ高さで描かれていた。
      // 3D と同じ POSE_HEIGHT_FACTOR を使い、描画高さ = 66 × 係数 とする。
      // framePose は drawFighter が fighterFramePoseFor で渡す (なければ
      // FighterPose の値をフォールバックにする)。幅はアスペクトを保って連動する。
      const poseK = poseHeightFactor(extra?.framePose ?? pose, charId);
      frameDw = 66 * poseK * (iw / ih);
      frameDh = 66 * poseK;
      if (pose === "idle") {
        const standW = FRAME_STAND_W[charId] ?? 60;
        const cap = standW * 1.5;
        if (frameDw > cap) {
          const k = cap / frameDw;
          frameDw *= k;
          frameDh *= k;
        }
      }
      frameTopY = 33 - (ih / 2 + frameImg0.feetOffsetY) * s0 * (frameDh / 66);
    }
    const spr = shadowSpriteFor(frameImg0.img, frameDw, frameDh, frameTopY, u, extra?.colorFilter ?? "");
    if (spr) {
      ctx.shadowBlur = 0;
      // PERF (重さ対策 2026-12-07): filter はスプライトに焼き込み済みのため
      // ここでは外す (毎フレームの filtered drawImage を避ける)。パリィ発光は
      // 従来通り filter 下で描くよう、描いた直後に戻す。
      ctx.filter = "none";
      ctx.drawImage(spr.canvas, spr.x0, spr.y0, spr.w, spr.h);
      if (extra?.colorFilter) ctx.filter = extra.colorFilter;
    } else {
      ctx.shadowColor = "rgba(0,0,0,0.65)";
      ctx.shadowBlur = 4;
      ctx.shadowOffsetY = 2;
      ctx.drawImage(frameImg0.img, -frameDw / 2, frameTopY, frameDw, frameDh);
    }
    // パリィの目の黄色発光 (§48E V-P1。本家: パリィ成立で目が黄色く光る)。
    // レイジの赤い目 (drawFighter のオーバーレイ) と同じ局所座標
    // (頭 (0,-24)、目 (-4,-26)/(5,-26)) に黄色い光を重ねる。トレース絵の
    // 目位置はポーズで変わるため近似だが、レイジの目も同じ近似で描いている。
    if (extra?.parryGlow) {
      ctx.save();
      ctx.shadowColor = "#ffd60a";
      ctx.shadowBlur = 10;
      ctx.fillStyle = "#ffe45c";
      for (const ex of [-4, 5]) {
        ctx.beginPath();
        ctx.arc(ex, -26, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();
    return;
  }
  // 動き: 前傾・呼吸・スカッシュ&ストレッチ・しゃがみをアニメから取る。
  // しゃがみは縦を 0.78 倍まで潰す (§38: ため・しゃがみを画像に強く反映するため深くした。旧 0.86)。
  const squashY = anim.scaleY * (1 - 0.22 * anim.crouch);
  const squashX = anim.scaleX * (1 + 0.1 * anim.crouch);
  // 攻撃の3相で体の動きを変える (ため=引いて縮む、振り=伸びて前に出る、後隙=戻る)。
  // §38: ため・振りの傾きと伸縮を約 3 倍にして読みやすくする (旧 -0.05 / 0.06・0.97 / 1.04)。
  const phaseLean = pose === "attack" && anim.attackPhase === "windup" ? -0.15 : pose === "attack" && anim.attackPhase === "active" ? 0.15 : 0;
  const phaseScaleY = pose === "attack" && anim.attackPhase === "windup" ? 0.92 : pose === "attack" && anim.attackPhase === "active" ? 1.08 : 1;
  // 攻撃の突進 (V-ATK): 攻撃フレーム絵が 0 枚のため、レンダーは傾き・伸縮
  // しかせず静止画に見える。ためで引き (後ろ)、振りで前に出る (前進) の
  // 平行移動を足し、攻撃が「動いて」見えるようにする。向きは facing で
  // 反転済みなので +x が前。真の修正は攻撃フレーム絵のトレース (別途)。
  const lungeX = pose === "attack" && anim.attackPhase === "windup" ? -4 : pose === "attack" && anim.attackPhase === "active" ? 7 : pose === "attack" ? 2 : 0;
  // 走行中は速度線、ため中は震えを見せる (runFrac / charge を描画で使う)。
  ctx.rotate(anim.lean + anim.tumble + phaseLean + anim.runFrac * 0.04 + anim.rollRot);
  ctx.translate(lungeX, anim.bobY);
  ctx.scale(squashX, squashY * phaseScaleY);
  if (anim.charge > 0 && anim.attackPhase == null) {
    ctx.translate(Math.sin(t * 40) * anim.charge * 1.5, 0);
  }
  if (anim.runFrac > 0.6) {
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.lineWidth = 2;
    for (let i = 0; i < 3; i++) {
      const ly = -12 + i * 14;
      ctx.beginPath();
      ctx.moveTo(-32 - anim.runFrac * 8, ly);
      ctx.lineTo(-24 - anim.runFrac * 8, ly);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 196K: 試合中に公式レンダー (宣材写真の1ポーズ静止画) は使わない。
  // フレーム絵が無い場合はこのまま下のベクター描画に進む。
  // (レンダーはキャラ選択画面・ポートレートでのみ使う。)

  if (charId === "mario") {
    // 靴・足 (歩行で交互に前後・持ち上がる)
    ctx.fillStyle = "#5b3a1a";
    rr(ctx, -16 + anim.legBackX, 24 - anim.legBackLift, 13, 8, 3);
    rr(ctx, 3 + anim.legFwdX, 24 - anim.legFwdLift, 13, 8, 3);
    // ズボン (オーバーオール)
    ctx.fillStyle = c.accent;
    rr(ctx, -14, 12, 28, 14, 4);
    // 上着
    ctx.fillStyle = c.main;
    rr(ctx, -17, -8, 34, 14, 6);
    // オーバーオールの肩ひも・ボタン
    ctx.fillStyle = c.accent;
    ctx.fillRect(-10, -8, 4, 10);
    ctx.fillRect(6, -8, 4, 10);
    ctx.fillStyle = "#ffd60a";
    circle(ctx, -8, 2, 2.2);
    circle(ctx, 8, 2, 2.2);
    // 腕 (攻撃時は前に伸ばす。ため中は後ろに引く)
    ctx.fillStyle = c.main;
    circle(ctx, -19 + anim.armBackReach * 6, -2 - anim.armBackUp * 8, 5);
    if (pose === "attack") {
      ctx.strokeStyle = c.main;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(16, -2);
      ctx.lineTo(16 + anim.armReach * 16, -2 - anim.armUp * 12);
      ctx.stroke();
      ctx.fillStyle = c.skin;
      circle(ctx, 18 + anim.armReach * 16, -3 - anim.armUp * 12, 6);
    } else {
      circle(ctx, 19 + anim.armReach * 6, -2 - anim.armUp * 6, 5);
    }
    // 顔
    ctx.fillStyle = c.skin;
    circle(ctx, 0, -20, 13);
    // 鼻・ヒゲ
    circle(ctx, 14, -16, 3.5);
    ctx.fillStyle = "#3b2a1a";
    ellipse(ctx, 8, -11, 7, 2.6);
    // 目
    drawEyes(ctx, 4, 12, -23, dizzySwirl, 2.6, anim.blink, shocked);
    // 帽子
    ctx.fillStyle = c.main;
    ctx.beginPath();
    ctx.arc(0, -21, 13.5, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    rr(ctx, 6, -27, 15, 5, 2.5);
    ctx.fillStyle = "#ffffff";
    circle(ctx, 0, -30, 3);
  } else if (charId === "link") {
    // 靴 (歩行で交互に前後・持ち上がる)
    ctx.fillStyle = "#6b4a2a";
    rr(ctx, -16 + anim.legBackX, 24 - anim.legBackLift, 13, 8, 3);
    rr(ctx, 3 + anim.legFwdX, 24 - anim.legFwdLift, 13, 8, 3);
    // チュニック
    ctx.fillStyle = c.main;
    ctx.beginPath();
    ctx.moveTo(-16, 26);
    ctx.lineTo(16, 26);
    ctx.lineTo(12, -6);
    ctx.lineTo(-12, -6);
    ctx.closePath();
    ctx.fill();
    // ベルト
    ctx.fillStyle = "#6b4a2a";
    ctx.fillRect(-14, 8, 28, 5);
    // 腕・剣 (攻撃時は剣を振る。ため中は後ろに引く)
    ctx.fillStyle = c.main;
    circle(ctx, -19 + anim.armBackReach * 6, -2 - anim.armBackUp * 8, 5);
    if (pose === "attack") {
      ctx.strokeStyle = "#dfe6f3";
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(16, -4);
      ctx.lineTo(16 + anim.armReach * 22, -4 - anim.armUp * 22);
      ctx.stroke();
      ctx.strokeStyle = "#ffd60a";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(12, -8);
      ctx.lineTo(22, -2);
      ctx.stroke();
      ctx.fillStyle = c.skin;
      circle(ctx, 16 + anim.armReach * 8, -4 - anim.armUp * 8, 5);
    } else {
      circle(ctx, 19 + anim.armReach * 6, -2 - anim.armUp * 6, 5);
      // 背中の剣
      ctx.strokeStyle = "#b9c4d6";
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(-14, 12);
      ctx.lineTo(6, -26);
      ctx.stroke();
    }
    // 顔
    ctx.fillStyle = c.skin;
    circle(ctx, 0, -20, 12);
    // 金髪
    ctx.fillStyle = "#ffd60a";
    ctx.beginPath();
    ctx.arc(-2, -22, 12, Math.PI * 0.6, Math.PI * 1.5);
    ctx.closePath();
    ctx.fill();
    drawEyes(ctx, 3, 11, -22, dizzySwirl, 2.6, anim.blink, shocked);
    // 帽子 (後ろへなびくとんがり帽)
    ctx.fillStyle = c.main;
    ctx.beginPath();
    ctx.moveTo(-12, -27);
    ctx.lineTo(-30, -38);
    ctx.lineTo(-6, -31);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, -22, 12.5, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
  } else if (charId === "pikachu") {
    // しっぽ (ギザギザ)
    ctx.fillStyle = "#b08900";
    ctx.beginPath();
    ctx.moveTo(-16, 12);
    ctx.lineTo(-30, 4);
    ctx.lineTo(-23, 2);
    ctx.lineTo(-34, -8);
    ctx.lineTo(-25, -10);
    ctx.lineTo(-18, -2);
    ctx.closePath();
    ctx.fill();
    // 体 (まん丸)
    ctx.fillStyle = c.main;
    circle(ctx, 0, 2, 21);
    // 耳 (黒い先端付き)
    ctx.save();
    ctx.translate(-11, -22);
    ctx.rotate(-0.35);
    ctx.fillStyle = c.main;
    ellipse(ctx, 0, -6, 4.5, 12);
    ctx.fillStyle = "#141226";
    ellipse(ctx, 0, -15, 4.5, 4.5);
    ctx.restore();
    ctx.save();
    ctx.translate(11, -22);
    ctx.rotate(0.3);
    ctx.fillStyle = c.main;
    ellipse(ctx, 0, -6, 4.5, 12);
    ctx.fillStyle = "#141226";
    ellipse(ctx, 0, -15, 4.5, 4.5);
    ctx.restore();
    // ほっぺ
    ctx.fillStyle = "#ff6b6b";
    circle(ctx, -15, 0, 4.5);
    circle(ctx, 15, 0, 4.5);
    // 目 (V-1706-12 訂正: ピカチュウは気絶で渦巻き目。V-2201-NEW4: 驚き顔)
    if (shocked) {
      drawEyes(ctx, -7, 7, -8, false, 2.6, 0, true);
    } else if (dizzySwirl) {
      drawEyes(ctx, -7, 7, -8, true, 2.6, 0);
    } else {
      ctx.fillStyle = "#141226";
      ellipse(ctx, -7, -8, 2.6, 4.2 * (1 - anim.blink));
      ellipse(ctx, 7, -8, 2.6, 4.2 * (1 - anim.blink));
      ctx.fillStyle = "#ffffff";
      circle(ctx, -6, -10, 1.2);
      circle(ctx, 8, -10, 1.2);
    }
    // 口
    ctx.strokeStyle = "#141226";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, 1, 3, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
    // 足 (歩行で交互に前後・持ち上がる)
    ctx.fillStyle = c.main;
    ellipse(ctx, -10 + anim.legBackX, 21 - anim.legBackLift, 6.5, 4);
    ellipse(ctx, 10 + anim.legFwdX, 21 - anim.legFwdLift, 6.5, 4);
    // 腕
    circle(ctx, -20 + anim.armBackReach * 5, 4 - anim.armBackUp * 8, 4);
    if (pose === "attack") {
      circle(ctx, 20 + anim.armReach * 10, -2 - anim.armUp * 8, 5);
      // 電気の火花
      ctx.fillStyle = "#fff3a3";
      drawStar(ctx, 28 + anim.armReach * 10, -6 - anim.armUp * 8, 7, 3, 5);
    } else {
      circle(ctx, 20 + anim.armReach * 5, 4 - anim.armUp * 5, 4);
    }
  } else if (charId === "kirby") {
    // K-36: 誰かを飲み込んでいるときは体が膨らむ (本家: ほっぺが膨らみ体が大きく丸くなる)。
    if (extra?.swallowing) ctx.scale(1.15, 1.15);
    // 体 (まん丸)
    ctx.fillStyle = c.main;
    circle(ctx, 0, 0, 22);
    // 足 (歩行で交互に前後・持ち上がる。攻撃時は前に蹴り出す)
    ctx.fillStyle = "#e64980";
    ellipse(ctx, -11 + anim.legBackX, 20 - anim.legBackLift, 7, 5);
    if (pose === "attack") {
      ellipse(ctx, 26 + anim.legFwdX, 14 - anim.legFwdLift, 9, 6);
    } else {
      ellipse(ctx, 11 + anim.legFwdX, 20 - anim.legFwdLift, 7, 5);
    }
    // 腕
    circle(ctx, -22 + anim.armBackReach * 5, 2 - anim.armBackUp * 8, 5);
    if (pose === "attack") {
      circle(ctx, 20 + anim.armReach * 10, -2 - anim.armUp * 8, 5);
    } else {
      circle(ctx, 22 + anim.armReach * 5, 2 - anim.armUp * 5, 5);
    }
    // 目 (V-1706-12 訂正: カービィは気絶で渦巻き目。V-2201-NEW4: 驚き顔)
    if (shocked) {
      drawEyes(ctx, -6, 6, -8, false, 2.6, 0, true);
    } else if (dizzy) {
      drawEyes(ctx, -6, 6, -8, true);
    } else {
      ctx.fillStyle = "#1971c2";
      ellipse(ctx, -6, -8, 3, 6 * (1 - anim.blink));
      ellipse(ctx, 6, -8, 3, 6 * (1 - anim.blink));
      ctx.fillStyle = "#ffffff";
      circle(ctx, -5, -11, 1.4);
      circle(ctx, 7, -11, 1.4);
    }
    // 口 (K-36: 吸い込み中は大きく開く。本家は口の中が暗いピンク)
    ctx.fillStyle = "#a61e4d";
    if (extra?.inhaling) {
      ellipse(ctx, 0, 5, 8, 10);
      ctx.fillStyle = "#6d0f33";
      ellipse(ctx, 0, 6, 5, 7);
    } else {
      ellipse(ctx, 0, 3, 3, 4);
    }
  } else if (charId === "donkeyKong") {
    // 足 (歩行で交互に前後・持ち上がる)
    ctx.fillStyle = c.dark;
    ellipse(ctx, -12 + anim.legBackX, 28 - anim.legBackLift, 8, 5);
    ellipse(ctx, 12 + anim.legFwdX, 28 - anim.legFwdLift, 8, 5);
    // 体
    ctx.fillStyle = c.main;
    rr(ctx, -20, -6, 40, 34, 10);
    // 胸
    ctx.fillStyle = c.skin;
    ellipse(ctx, 4, 8, 13, 12);
    // ネクタイ
    ctx.fillStyle = c.accent;
    ctx.beginPath();
    ctx.moveTo(-2, -4);
    ctx.lineTo(12, -4);
    ctx.lineTo(5, 16);
    ctx.closePath();
    ctx.fill();
    // 腕 (長い)
    ctx.fillStyle = c.main;
    rr(ctx, -26 + anim.armBackReach * 5, -2 - anim.armBackUp * 8, 9, 22, 4);
    if (pose === "attack") {
      ctx.strokeStyle = c.main;
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.moveTo(18, 0);
      ctx.lineTo(18 + anim.armReach * 16, 4 - anim.armUp * 10);
      ctx.stroke();
      circle(ctx, 18 + anim.armReach * 18, 5 - anim.armUp * 10, 7);
    } else {
      rr(ctx, 17 + anim.armReach * 5, -2 - anim.armUp * 4, 9, 22, 4);
    }
    // 頭
    ctx.fillStyle = c.main;
    circle(ctx, 0, -22, 13);
    // 口元
    ctx.fillStyle = c.skin;
    ellipse(ctx, 6, -16, 8, 6);
    ctx.fillStyle = "#141226";
    circle(ctx, 13, -18, 2.2);
    // 目
    drawEyes(ctx, 1, 9, -26, dizzySwirl, 2.2, anim.blink, shocked);
    // 毛
    ctx.fillStyle = "#141226";
    ctx.beginPath();
    ctx.moveTo(-8, -32);
    ctx.lineTo(-4, -38);
    ctx.lineTo(0, -32);
    ctx.lineTo(4, -38);
    ctx.lineTo(8, -32);
    ctx.closePath();
    ctx.fill();
  } else if (charId === "krool") {
    // キングクルール (ワニの王。重量級なので体を一回り大きく描く)
    // しっぽ (後ろに長く)
    ctx.fillStyle = c.dark;
    ctx.beginPath();
    ctx.moveTo(-18, 6);
    ctx.lineTo(-40, 2);
    ctx.lineTo(-40, 14);
    ctx.lineTo(-18, 16);
    ctx.closePath();
    ctx.fill();
    // マント (赤。体の後ろに垂らす。走る・跳ぶ・ふっとぶとなびく)
    const capeGrad = ctx.createLinearGradient(0, -16, 0, 30);
    capeGrad.addColorStop(0, "#c0392b");
    capeGrad.addColorStop(1, "#7b241c");
    ctx.fillStyle = capeGrad;
    ctx.beginPath();
    ctx.moveTo(-12, -16);
    ctx.lineTo(-30 + capeSwayX, 28);
    ctx.quadraticCurveTo(-19 + capeSwayX2, 31, -8 + capeSwayX2, 28);
    ctx.lineTo(-8, -12);
    ctx.closePath();
    ctx.fill();
    // 足 (大きく平たい)
    ctx.fillStyle = c.dark;
    rr(ctx, -16 + anim.legBackX, 24 - anim.legBackLift, 16, 9, 3);
    rr(ctx, 4 + anim.legFwdX, 24 - anim.legFwdLift, 16, 9, 3);
    // 爪
    ctx.fillStyle = "#ffffff";
    circle(ctx, 20 + anim.legFwdX, 27 - anim.legFwdLift, 1.6);
    circle(ctx, 16 + anim.legFwdX, 28 - anim.legFwdLift, 1.6);
    // 体 (大きな腹)
    ctx.fillStyle = c.main;
    rr(ctx, -22, -10, 46, 38, 12);
    // 腹 (クリーム色の腹板)
    ctx.fillStyle = "#f5e6c8";
    ellipse(ctx, 3, 12, 16, 13);
    // 腕 (短い)
    ctx.fillStyle = c.main;
    circle(ctx, -24 + anim.armBackReach * 5, 0 - anim.armBackUp * 8, 5.5);
    if (pose === "attack") {
      ctx.strokeStyle = c.main;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(20, 0);
      ctx.lineTo(20 + anim.armReach * 16, 2 - anim.armUp * 10);
      ctx.stroke();
      circle(ctx, 20 + anim.armReach * 18, 3 - anim.armUp * 10, 7.5);
    } else {
      circle(ctx, 22 + anim.armReach * 5, 0 - anim.armUp * 4, 5.5);
    }
    // 頭 (ワニの頭)
    ctx.fillStyle = c.main;
    circle(ctx, 2, -24, 14);
    // 口元 (前に突き出した顎)
    ctx.fillStyle = c.main;
    rr(ctx, 8, -28, 18, 10, 5);
    // 口の線
    ctx.fillStyle = c.dark;
    ctx.fillRect(10, -20, 15, 2);
    // 牙
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(13, -20);
    ctx.lineTo(15, -15);
    ctx.lineTo(17, -20);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(19, -20);
    ctx.lineTo(21, -15);
    ctx.lineTo(23, -20);
    ctx.closePath();
    ctx.fill();
    // 鼻
    ctx.fillStyle = c.dark;
    circle(ctx, 24, -26, 1.8);
    // 目
    drawEyes(ctx, 0, 8, -30, dizzySwirl, 2.6, anim.blink, shocked);
    // 王冠 (金。3D 風。投げた・落ちている王冠と同じ描画)。
    // 王冠がない間 (投げた・崖外に落ちた) は頭に描かない (本家と同じ)。
    if (extra?.crown !== false) drawCrown(ctx, -2, -37, 10);
  } else if (charId === "steve") {
    // スティーブ (ブロック体。角ばったマイクラ風の体)
    // 足 (角ばったブーツ)
    ctx.fillStyle = c.dark;
    ctx.fillRect(-14 + anim.legBackX, 24 - anim.legBackLift, 12, 8);
    ctx.fillRect(2 + anim.legFwdX, 24 - anim.legFwdLift, 12, 8);
    // ズボン (青)
    ctx.fillStyle = "#3b4fd8";
    ctx.fillRect(-13, 10, 26, 14);
    // 上着 (シアンのシャツ)
    ctx.fillStyle = c.main;
    ctx.fillRect(-14, -10, 28, 20);
    // 腕 (角ばった)
    ctx.fillStyle = c.main;
    ctx.fillRect(-20 + anim.armBackReach * 5, -8 - anim.armBackUp * 8, 6, 16);
    if (pose === "attack") {
      ctx.strokeStyle = c.main;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(14, -4);
      ctx.lineTo(14 + anim.armReach * 16, -4 - anim.armUp * 10);
      ctx.stroke();
      ctx.fillRect(14 + anim.armReach * 16, -8 - anim.armUp * 10, 9, 9);
    } else {
      ctx.fillRect(14 + anim.armReach * 5, -8 - anim.armUp * 4, 6, 16);
    }
    // 頭 (角ばった)
    ctx.fillStyle = "#e8b98a";
    ctx.fillRect(-11, -36, 22, 20);
    // 髪 (濃い茶)
    ctx.fillStyle = "#4a2c14";
    ctx.fillRect(-11, -36, 22, 5);
    ctx.fillRect(-11, -31, 4, 4);
    ctx.fillRect(7, -31, 4, 4);
    // ヒゲ
    ctx.fillStyle = "#4a2c14";
    ctx.fillRect(-6, -20, 16, 4);
    // 目 (瞬き対応)
    drawEyes(ctx, -4, 6, -28, dizzySwirl, 2.4, anim.blink, shocked);
    // 鼻
    ctx.fillStyle = "#c98d5f";
    ctx.fillRect(0, -26, 3, 4);
  } else if (charId === "kazuya") {
    // カズヤ (鉄拳スタイル。素肌の上半身・白い道着ズボン・赤いグローブ)
    // 足 (黒い足袋)
    ctx.fillStyle = "#222222";
    rr(ctx, -14 + anim.legBackX, 24 - anim.legBackLift, 12, 8, 3);
    rr(ctx, 2 + anim.legFwdX, 24 - anim.legFwdLift, 12, 8, 3);
    // 道着ズボン (白・赤帯)
    ctx.fillStyle = "#f5f5f5";
    rr(ctx, -13, 10, 26, 14, 3);
    ctx.fillStyle = "#c0392b";
    ctx.fillRect(-13, 10, 26, 4);
    // 上半身 (素肌)
    ctx.fillStyle = "#e8b98a";
    rr(ctx, -15, -10, 30, 20, 6);
    // 腕 (赤いグローブ)
    ctx.fillStyle = "#e8b98a";
    circle(ctx, -18 + anim.armBackReach * 5, -2 - anim.armBackUp * 8, 5);
    if (pose === "attack") {
      ctx.strokeStyle = "#e8b98a";
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(14, -4);
      ctx.lineTo(14 + anim.armReach * 16, -4 - anim.armUp * 10);
      ctx.stroke();
      ctx.fillStyle = "#c0392b";
      circle(ctx, 16 + anim.armReach * 18, -4 - anim.armUp * 10, 8);
    } else {
      ctx.fillStyle = "#c0392b";
      circle(ctx, 16 + anim.armReach * 5, -2 - anim.armUp * 4, 6);
    }
    // 頭 (素肌)
    ctx.fillStyle = "#e8b98a";
    circle(ctx, 0, -24, 12);
    // 髪 (黒いトゲ髪)
    ctx.fillStyle = "#1a1a1a";
    ctx.beginPath();
    ctx.moveTo(-12, -28);
    ctx.lineTo(-14, -40);
    ctx.lineTo(-8, -33);
    ctx.lineTo(-4, -42);
    ctx.lineTo(0, -34);
    ctx.lineTo(5, -42);
    ctx.lineTo(8, -33);
    ctx.lineTo(12, -38);
    ctx.lineTo(12, -27);
    ctx.closePath();
    ctx.fill();
    // 目 (攻撃中はデビルアイが紫に光る)
    if (pose === "attack") {
      ctx.fillStyle = "#a020f0";
      circle(ctx, -4, -26, 3);
      circle(ctx, 5, -26, 3);
    } else {
      drawEyes(ctx, -4, 5, -26, dizzySwirl, 2.4, anim.blink, shocked);
    }
    // 口 (への字)
    ctx.strokeStyle = "#8a5a3b";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-3, -16);
    ctx.lineTo(3, -16);
    ctx.stroke();
  } else if (charId === "bowser") {
    // クッパ (甲羅の王。クルールよりさらに大きく描く)
    // しっぽ (太い)
    ctx.fillStyle = c.dark;
    ctx.beginPath();
    ctx.moveTo(-20, 4);
    ctx.lineTo(-46, -2);
    ctx.lineTo(-46, 14);
    ctx.lineTo(-20, 16);
    ctx.closePath();
    ctx.fill();
    // 甲羅 (緑・背中に大きく)
    ctx.fillStyle = c.main;
    ellipse(ctx, -8, 4, 26, 22);
    // 甲羅のトゲ (白)
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(-26, -12);
    ctx.lineTo(-22, -22);
    ctx.lineTo(-18, -12);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-12, -16);
    ctx.lineTo(-8, -26);
    ctx.lineTo(-4, -16);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(2, -16);
    ctx.lineTo(6, -26);
    ctx.lineTo(10, -16);
    ctx.closePath();
    ctx.fill();
    // 足 (大きく平たい・爪付き)
    ctx.fillStyle = "#e8b98a";
    rr(ctx, -18 + anim.legBackX, 24 - anim.legBackLift, 17, 9, 3);
    rr(ctx, 4 + anim.legFwdX, 24 - anim.legFwdLift, 17, 9, 3);
    ctx.fillStyle = "#ffffff";
    circle(ctx, 21 + anim.legFwdX, 27 - anim.legFwdLift, 1.8);
    circle(ctx, 17 + anim.legFwdX, 28 - anim.legFwdLift, 1.8);
    // 体 (大きな腹)
    ctx.fillStyle = c.main;
    rr(ctx, -25, -10, 52, 38, 12);
    // 腹 (クリーム色)
    ctx.fillStyle = "#f5e6c8";
    ellipse(ctx, 4, 12, 18, 14);
    // 腕 (太い)
    ctx.fillStyle = c.main;
    circle(ctx, -27 + anim.armBackReach * 5, 0 - anim.armBackUp * 8, 7);
    if (pose === "attack") {
      ctx.strokeStyle = c.main;
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.moveTo(22, 0);
      ctx.lineTo(22 + anim.armReach * 16, 2 - anim.armUp * 10);
      ctx.stroke();
      circle(ctx, 22 + anim.armReach * 18, 3 - anim.armUp * 10, 9);
    } else {
      circle(ctx, 24 + anim.armReach * 5, 0 - anim.armUp * 4, 7);
    }
    // 頭 (大きく角ばった)
    ctx.fillStyle = c.main;
    rr(ctx, -12, -38, 28, 22, 8);
    // 口元 (前に突き出した顎)
    ctx.fillStyle = "#f5e6c8";
    rr(ctx, 8, -28, 20, 12, 5);
    // 牙
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(12, -20);
    ctx.lineTo(14, -14);
    ctx.lineTo(16, -20);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(20, -20);
    ctx.lineTo(22, -14);
    ctx.lineTo(24, -20);
    ctx.closePath();
    ctx.fill();
    // 角 (頭の上)
    ctx.fillStyle = "#f5e6c8";
    ctx.beginPath();
    ctx.moveTo(-8, -36);
    ctx.lineTo(-10, -44);
    ctx.lineTo(-4, -38);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(6, -38);
    ctx.lineTo(6, -46);
    ctx.lineTo(11, -38);
    ctx.closePath();
    ctx.fill();
    // 赤いたてがみ
    ctx.fillStyle = "#c0392b";
    ctx.beginPath();
    ctx.moveTo(-12, -34);
    ctx.lineTo(-18, -26);
    ctx.lineTo(-12, -22);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-12, -24);
    ctx.lineTo(-18, -16);
    ctx.lineTo(-12, -12);
    ctx.closePath();
    ctx.fill();
    // 鼻
    ctx.fillStyle = c.dark;
    circle(ctx, 26, -26, 2);
    // 目 (怒った目)
    drawEyes(ctx, -2, 8, -30, dizzySwirl, 2.8, anim.blink, shocked);
    // 眉 (怒り)
    ctx.strokeStyle = c.dark;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-6, -35);
    ctx.lineTo(2, -33);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(5, -33);
    ctx.lineTo(12, -35);
    ctx.stroke();
  } else if (charId === "ganondorf") {
    // ガノンドロフ (ゲルドの王。背が高く、長い赤髪・黒鎧・金縁)
    // マント (黒赤。体の後ろに垂らす。クルールと同じく走る・跳ぶ・ふっとぶとなびく)
    const capeGrad = ctx.createLinearGradient(0, -18, 0, 32);
    capeGrad.addColorStop(0, "#571515");
    capeGrad.addColorStop(1, "#240606");
    ctx.fillStyle = capeGrad;
    ctx.beginPath();
    ctx.moveTo(-12, -18);
    ctx.lineTo(-32 + capeSwayX, 30);
    ctx.quadraticCurveTo(-20 + capeSwayX2, 33, -8 + capeSwayX2, 30);
    ctx.lineTo(-8, -12);
    ctx.closePath();
    ctx.fill();
    // 背中の剣 (飾り。斜めに背負う)
    ctx.strokeStyle = "#c0c0c0";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(-14, -6);
    ctx.lineTo(4, -44);
    ctx.stroke();
    ctx.fillStyle = "#d4af37";
    circle(ctx, -14, -6, 3);
    // 足 (長く黒いブーツ)
    ctx.fillStyle = "#1a1a1a";
    rr(ctx, -13 + anim.legBackX, 24 - anim.legBackLift, 12, 9, 3);
    rr(ctx, 3 + anim.legFwdX, 24 - anim.legFwdLift, 12, 9, 3);
    // 脚 (長い)
    ctx.fillStyle = "#222222";
    rr(ctx, -12, 8, 24, 16, 3);
    // 鎧 (黒・金縁)
    ctx.fillStyle = "#222222";
    rr(ctx, -16, -14, 32, 24, 6);
    ctx.strokeStyle = "#d4af37";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(-16, -14, 32, 24);
    // 腕 (鎧の腕・大きな拳)
    ctx.fillStyle = "#222222";
    circle(ctx, -20 + anim.armBackReach * 5, -2 - anim.armBackUp * 8, 6);
    if (pose === "attack") {
      ctx.strokeStyle = "#222222";
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.moveTo(14, -4);
      ctx.lineTo(14 + anim.armReach * 16, -4 - anim.armUp * 10);
      ctx.stroke();
      ctx.fillStyle = "#8a6d4b";
      circle(ctx, 16 + anim.armReach * 18, -4 - anim.armUp * 10, 8);
    } else {
      ctx.fillStyle = "#8a6d4b";
      circle(ctx, 18 + anim.armReach * 5, -2 - anim.armUp * 4, 6);
    }
    // 頭 (浅黒い肌)
    ctx.fillStyle = "#8a6d4b";
    circle(ctx, 0, -28, 12);
    // 長い赤髪 (背中に流れる)
    ctx.fillStyle = "#a02020";
    ctx.beginPath();
    ctx.moveTo(-12, -30);
    ctx.lineTo(-16, 6);
    ctx.lineTo(-8, 6);
    ctx.lineTo(-6, -26);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-10, -36);
    ctx.lineTo(-2, -42);
    ctx.lineTo(6, -36);
    ctx.lineTo(10, -30);
    ctx.lineTo(2, -30);
    ctx.lineTo(-4, -32);
    ctx.closePath();
    ctx.fill();
    // 額の宝石 (金)
    ctx.fillStyle = "#d4af37";
    circle(ctx, 0, -36, 2);
    // 目 (鋭い目)
    drawEyes(ctx, -4, 5, -30, dizzySwirl, 2.4, anim.blink, shocked);
    // あごひげ
    ctx.fillStyle = "#a02020";
    ctx.fillRect(-3, -18, 7, 5);
  } else if (charId === "falcon") {
    // 靴・足 (歩行で交互に前後・持ち上がる)
    ctx.fillStyle = "#1a2460";
    rr(ctx, -16 + anim.legBackX, 24 - anim.legBackLift, 13, 8, 3);
    rr(ctx, 3 + anim.legFwdX, 24 - anim.legFwdLift, 13, 8, 3);
    // スーツ (ネイビー)
    ctx.fillStyle = c.dark;
    rr(ctx, -14, 10, 28, 15, 4);
    ctx.fillStyle = c.main;
    rr(ctx, -17, -8, 34, 16, 6);
    // ベルト・胸の金ライン
    ctx.fillStyle = c.accent;
    ctx.fillRect(-15, 6, 30, 4);
    ctx.beginPath();
    ctx.moveTo(-8, -6);
    ctx.lineTo(8, -6);
    ctx.lineTo(0, 4);
    ctx.closePath();
    ctx.fill();
    // 腕 (攻撃時は前に伸ばす。ため中は後ろに引く)
    ctx.fillStyle = c.main;
    circle(ctx, -19 + anim.armBackReach * 6, -2 - anim.armBackUp * 8, 5);
    if (pose === "attack") {
      ctx.strokeStyle = c.main;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(16, -2);
      ctx.lineTo(16 + anim.armReach * 16, -2 - anim.armUp * 12);
      ctx.stroke();
      ctx.fillStyle = c.skin;
      circle(ctx, 18 + anim.armReach * 16, -3 - anim.armUp * 12, 6);
    } else {
      circle(ctx, 19 + anim.armReach * 6, -2 - anim.armUp * 6, 5);
    }
    // ヘルメット
    ctx.fillStyle = c.main;
    circle(ctx, 0, -20, 13);
    // バイザー (青)
    ctx.fillStyle = "#9fd8ff";
    rr(ctx, 2, -25, 11, 6, 3);
    ctx.fillStyle = "#1a2460";
    circle(ctx, 6, -22, 1.6 * (1 - anim.blink));
    circle(ctx, 11, -22, 1.6 * (1 - anim.blink));
    // マフラー (金。なびく)
    ctx.fillStyle = c.accent;
    ellipse(ctx, -12, -12, 9, 4, -0.5);
    rr(ctx, -28 - Math.sin(t * 5) * 2, -16, 14, 5, 2.5);
  } else if (charId === "samus") {
    if (extra?.morphBall) {
      // モーフボール (ボム設置中): 球体だけ描く
      // V-2706-NEW37: ロール中のモーフボールは地面に置く (中心 y=+13 で
      // 底が足裏 +33 に付く)。ボム設置中は従来通り (0,-2)。
      const ballY = extra?.rollBall ? 13 : -2;
      ctx.fillStyle = c.main;
      circle(ctx, 0, ballY, 20);
      ctx.fillStyle = c.dark;
      ctx.beginPath();
      ctx.arc(0, ballY, 20, Math.PI * 0.15, Math.PI * 0.85);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#7CFC00";
      circle(ctx, 0, ballY, 7);
      ctx.fillStyle = c.light;
      ellipse(ctx, -7, ballY - 7, 6, 4, -0.5);
    } else {
      // 靴・足 (歩行で交互に前後・持ち上がる)
      ctx.fillStyle = "#4a4a52";
      rr(ctx, -16 + anim.legBackX, 24 - anim.legBackLift, 13, 8, 3);
      rr(ctx, 3 + anim.legFwdX, 24 - anim.legFwdLift, 13, 8, 3);
      // 脚アーマー
      ctx.fillStyle = c.dark;
      rr(ctx, -14, 10, 28, 15, 4);
      // 胴アーマー
      ctx.fillStyle = c.main;
      rr(ctx, -17, -8, 34, 16, 6);
      // 胸の発光コア
      ctx.fillStyle = c.light;
      circle(ctx, 0, -1, 6);
      ctx.fillStyle = "#7CFC00";
      circle(ctx, 0, -1, 3);
      // 肩アーマー
      ctx.fillStyle = c.light;
      circle(ctx, -16, -6, 7);
      circle(ctx, 16, -6, 7);
      // 左腕
      ctx.fillStyle = c.main;
      circle(ctx, -19 + anim.armBackReach * 6, -2 - anim.armBackUp * 8, 5);
      // アームキャノン (右腕。攻撃時は前に伸ばす)
      ctx.fillStyle = "#3a3a42";
      if (pose === "attack") {
        rr(ctx, 14 + anim.armReach * 8, -9 - anim.armUp * 6, 22, 11, 4);
        ctx.fillStyle = "#7CFC00";
        circle(ctx, 38 + anim.armReach * 8, -3 - anim.armUp * 6, 3.5);
      } else {
        rr(ctx, 14 + anim.armReach * 4, -9 - anim.armUp * 4, 20, 10, 4);
        ctx.fillStyle = "#7CFC00";
        circle(ctx, 35 + anim.armReach * 4, -4 - anim.armUp * 4, 3.2);
      }
      // ヘルメット
      ctx.fillStyle = c.main;
      circle(ctx, 0, -20, 13);
      // バイザー (緑)
      ctx.fillStyle = "#7CFC00";
      rr(ctx, 2, -25, 11, 7, 3);
      ctx.fillStyle = "#1a3a10";
      circle(ctx, 6, -21, 1.6 * (1 - anim.blink));
      circle(ctx, 11, -21, 1.6 * (1 - anim.blink));
      // ヘルメットの側面ベント
      ctx.fillStyle = c.dark;
      ctx.fillRect(-12, -24, 3, 8);
    }
  } else if (charId === "yoshi") {
    // 足 (オレンジの靴。歩行で交互に前後・持ち上がる)
    ctx.fillStyle = c.accent;
    rr(ctx, -16 + anim.legBackX, 24 - anim.legBackLift, 13, 8, 3);
    rr(ctx, 3 + anim.legFwdX, 24 - anim.legFwdLift, 13, 8, 3);
    // 背中のトゲ
    ctx.fillStyle = c.accent;
    ctx.beginPath();
    ctx.moveTo(-15, -6);
    ctx.lineTo(-24, -2);
    ctx.lineTo(-15, 2);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-17, 6);
    ctx.lineTo(-26, 10);
    ctx.lineTo(-17, 14);
    ctx.closePath();
    ctx.fill();
    // 体 (緑。白いお腹)
    ctx.fillStyle = c.main;
    ellipse(ctx, 0, 10, 17, 14);
    ctx.fillStyle = c.skin;
    ellipse(ctx, 6, 12, 10, 9);
    // 鞍 (背中のオレンジ)
    ctx.fillStyle = c.accent;
    ellipse(ctx, -13, 0, 7, 10, 0.4);
    ctx.fillStyle = "#ffffff";
    circle(ctx, -15, -4, 2);
    circle(ctx, -12, 4, 2);
    // 腕 (攻撃時は前に伸ばす)
    ctx.fillStyle = c.main;
    circle(ctx, -14 + anim.armBackReach * 6, 4 - anim.armBackUp * 8, 5);
    if (pose === "attack") {
      ctx.strokeStyle = c.main;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(14, 4);
      ctx.lineTo(14 + anim.armReach * 16, 4 - anim.armUp * 12);
      ctx.stroke();
      ctx.fillStyle = c.skin;
      circle(ctx, 16 + anim.armReach * 16, 5 - anim.armUp * 12, 5.5);
    } else {
      circle(ctx, 15 + anim.armReach * 6, 4 - anim.armUp * 6, 5);
    }
    // 頭 (大きめ)
    ctx.fillStyle = c.main;
    circle(ctx, 0, -20, 14);
    // 鼻先 (クリーム)
    ctx.fillStyle = c.skin;
    ellipse(ctx, 8, -13, 8, 6);
    ctx.fillStyle = "#141226";
    circle(ctx, 15, -15, 2.5);
    // 目 (白目に黒い瞳。V-2201-NEW4: 驚いたときは白目を大きく・瞳はそのまま)
    if (shocked) {
      ctx.fillStyle = "#ffffff";
      circle(ctx, 0, -24, 5.5);
      circle(ctx, 9, -25, 5.5);
      ctx.fillStyle = "#141226";
      circle(ctx, 1, -24, 2);
      circle(ctx, 10, -25, 2);
    } else {
      ctx.fillStyle = "#ffffff";
      circle(ctx, 0, -24, 4 * (1 - anim.blink * 0.7));
      circle(ctx, 9, -25, 4 * (1 - anim.blink * 0.7));
      ctx.fillStyle = "#141226";
      circle(ctx, 1, -24, 2);
      circle(ctx, 10, -25, 2);
    }
  } else if (charId === "marth") {
    // 靴・足 (歩行で交互に前後・持ち上がる)
    ctx.fillStyle = "#1a3a66";
    rr(ctx, -16 + anim.legBackX, 24 - anim.legBackLift, 13, 8, 3);
    rr(ctx, 3 + anim.legFwdX, 24 - anim.legFwdLift, 13, 8, 3);
    // チュニック
    ctx.fillStyle = c.main;
    ctx.beginPath();
    ctx.moveTo(-16, 26);
    ctx.lineTo(16, 26);
    ctx.lineTo(12, -6);
    ctx.lineTo(-12, -6);
    ctx.closePath();
    ctx.fill();
    // ベルト (金)
    ctx.fillStyle = c.accent;
    ctx.fillRect(-14, 8, 28, 5);
    // ケープ (後ろに垂れる)
    ctx.fillStyle = c.dark;
    rr(ctx, -20 + capeSwayX * 0.4, -8, 6, 26, 3);
    // 腕・剣 (攻撃時は剣を振る。ため中は後ろに引く)
    ctx.fillStyle = c.main;
    circle(ctx, -19 + anim.armBackReach * 6, -2 - anim.armBackUp * 8, 5);
    if (pose === "attack") {
      ctx.strokeStyle = "#dfe6f3";
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(16, -4);
      ctx.lineTo(16 + anim.armReach * 26, -4 - anim.armUp * 26);
      ctx.stroke();
      ctx.strokeStyle = c.accent;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(12, -8);
      ctx.lineTo(22, -2);
      ctx.stroke();
      ctx.fillStyle = c.skin;
      circle(ctx, 16 + anim.armReach * 8, -4 - anim.armUp * 8, 5);
    } else {
      ctx.fillStyle = c.skin;
      circle(ctx, 19 + anim.armReach * 6, -2 - anim.armUp * 6, 5);
      // 剣を下に構える
      ctx.strokeStyle = "#dfe6f3";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(18, 2);
      ctx.lineTo(26, 26);
      ctx.stroke();
      ctx.strokeStyle = c.accent;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(14, 0);
      ctx.lineTo(22, 4);
      ctx.stroke();
    }
    // 顔
    ctx.fillStyle = c.skin;
    circle(ctx, 0, -20, 12);
    // 青髪
    ctx.fillStyle = c.light;
    ctx.beginPath();
    ctx.arc(-2, -22, 12, Math.PI * 0.6, Math.PI * 1.5);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(-13, -26, 4, 12);
    // ティアラ (金・赤い宝石)
    ctx.fillStyle = c.accent;
    rr(ctx, -7, -31, 14, 4, 2);
    ctx.fillStyle = "#d21f3c";
    circle(ctx, 0, -29, 2);
    // 目
    drawEyes(ctx, 3, 11, -22, dizzySwirl, 2.6, anim.blink, shocked);
  } else {
    // フォックス
    // しっぽ
    ctx.fillStyle = c.main;
    ellipse(ctx, -24, 10, 11, 6, -0.4);
    ctx.fillStyle = "#ffffff";
    circle(ctx, -33, 7, 4.5);
    // 足 (歩行で交互に前後・持ち上がる)
    ctx.fillStyle = c.dark;
    rr(ctx, -14 + anim.legBackX, 24 - anim.legBackLift, 11, 8, 3);
    rr(ctx, 3 + anim.legFwdX, 24 - anim.legFwdLift, 11, 8, 3);
    // 体
    ctx.fillStyle = c.main;
    rr(ctx, -16, -4, 32, 32, 9);
    // 腕 (白い手袋)
    ctx.fillStyle = c.main;
    circle(ctx, -18 + anim.armBackReach * 5, 0 - anim.armBackUp * 8, 5);
    if (pose === "attack") {
      ctx.strokeStyle = c.main;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(14, 0);
      ctx.lineTo(14 + anim.armReach * 16, -4 - anim.armUp * 10);
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      circle(ctx, 14 + anim.armReach * 18, -5 - anim.armUp * 10, 6);
    } else {
      circle(ctx, 18 + anim.armReach * 5, 0 - anim.armUp * 5, 5);
      ctx.fillStyle = "#ffffff";
      circle(ctx, 20 + anim.armReach * 5, 4 - anim.armUp * 5, 3.5);
    }
    // 頭
    ctx.fillStyle = c.main;
    circle(ctx, 0, -20, 13);
    // 耳
    ctx.beginPath();
    ctx.moveTo(-11, -28);
    ctx.lineTo(-15, -42);
    ctx.lineTo(-3, -31);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(3, -31);
    ctx.lineTo(9, -42);
    ctx.lineTo(13, -28);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(-10, -30);
    ctx.lineTo(-12, -38);
    ctx.lineTo(-5, -31);
    ctx.closePath();
    ctx.fill();
    // 口元
    ctx.fillStyle = "#ffffff";
    ellipse(ctx, 7, -13, 8, 5);
    ctx.fillStyle = "#141226";
    circle(ctx, 14, -15, 2);
    // 目 (V-2201-NEW4: 驚いたときは目を見開く)
    if (shocked) {
      ctx.fillStyle = "#2b8a3e";
      circle(ctx, 2, -23, 3.6);
      circle(ctx, 10, -23, 3.6);
      ctx.fillStyle = "#ffffff";
      circle(ctx, 3, -24, 1.2);
      circle(ctx, 11, -24, 1.2);
    } else {
      ctx.fillStyle = "#2b8a3e";
      circle(ctx, 2, -23, 2.4 * (1 - anim.blink));
      circle(ctx, 10, -23, 2.4 * (1 - anim.blink));
    }
  }

  // がけ: 両手を上げる / アピール: 片手を上げる
  if (pose === "ledge") {
    ctx.fillStyle = c.main;
    circle(ctx, -16, -38, 5);
    circle(ctx, 16, -38, 5);
  }
  if (pose === "taunt") {
    ctx.fillStyle = c.main;
    circle(ctx, 20, -38, 5.5);
  }
  // V-1706-12 訂正: シールドブレイクの星＋ハローは drawFighterOverlays 側に集約
  // した (本家 Ultimate は頭上に星2個＋オレンジのハロー。旧はここで星3個、
  // オーバーレイ側でも星3個と二重に描いていた)。
  // 拾った王冠を持っている (手元に小さく描く。本家: 投げアイテムとして持つ)。
  if (extra?.heldCrown) drawCrown(ctx, 26, -4, 8, 0.3);
  // 拾った爆弾を持っている (手元に小さく描く。L-NEW-2。本家: 投げアイテムとして持つ)。
  if (extra?.heldBomb) {
    ctx.fillStyle = "#141226";
    circle(ctx, 26, -4, 8);
    ctx.fillStyle = "#ffd60a";
    drawStar(ctx, 31, -14, 4, 1.8, 5);
  }
  // タマゴ化 (ヨッシーのタマゴ産み): 卵の殻を上から描く。中の被害者は
  // 殻越しに薄く見える (白いシェル + 緑の斑点)。本家にない模様は付けない。
  if (extra?.egg) {
    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = "#f8f8f0";
    ellipse(ctx, 0, -4, 23, 29);
    ctx.fillStyle = "rgba(63,174,74,0.9)";
    circle(ctx, -9, -16, 5);
    circle(ctx, 10, 4, 4);
    circle(ctx, -5, 14, 3.5);
    ctx.fillStyle = "#ffffff";
    ellipse(ctx, -7, -18, 7, 11, -0.35);
    ctx.restore();
  }
  // 立体感: 上からの光 (白→透明→下は少し影)。source-atop で既に描いた
  // 部分にだけ掛かるため色・形は変わらない。金色のキラキラ・花火・星は
  // 本家にないので付けない (白フラッシュのみが既存の演出)。
  ctx.save();
  ctx.shadowBlur = 0;
  ctx.globalCompositeOperation = "source-atop";
  const sheen = ctx.createLinearGradient(0, -48, 0, 34);
  sheen.addColorStop(0, "rgba(255,255,255,0.20)");
  sheen.addColorStop(0.45, "rgba(255,255,255,0)");
  sheen.addColorStop(1, "rgba(0,0,0,0.16)");
  ctx.fillStyle = sheen;
  ctx.fillRect(-42, -48, 84, 84);
  ctx.restore();
  // パリィの目の黄色発光 (§48E V-P1。フレーム絵分岐と同じ描画)。
  if (extra?.parryGlow) {
    ctx.save();
    ctx.shadowColor = "#ffd60a";
    ctx.shadowBlur = 10;
    ctx.fillStyle = "#ffe45c";
    for (const ex of [-4, 5]) {
      ctx.beginPath();
      ctx.arc(ex, -26, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  // V-0106-2: アピールの共通身ぶり (本家: 各キャラに 3 種のアピールがあるが、
  // xcord には専用フレームがない。暫定で全キャラ共通の「手を上げる」身ぶりを
  // 描く。ヨッシーは専用分岐が既にあるため除く。真のキャラ別アピールには
  // トレースフレームが必要)。
  if (pose === "taunt" && charId !== "yoshi") {
    ctx.save();
    ctx.fillStyle = c.main;
    circle(ctx, 20, -38 - Math.sin(t * 6) * 3, 5.5);
    ctx.strokeStyle = "rgba(255,255,255,0.7)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(20, -30, 10, -Math.PI * 0.8, -Math.PI * 0.2);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawStar(ctx: Ctx, x: number, y: number, rOuter: number, rInner: number, points: number) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? rOuter : rInner;
    const a = (i * Math.PI) / points - Math.PI / 2;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

// ---- タンブル回転・投げポーズ用の描画専用ストア ----
// computeFighterAnim は純粋関数のため、角度の蓄積と投げの検出はここで持つ。
// 描画だけの話で、判定や勝敗には一切影響しない。両ファイルで同一。
// 詳細スタッツ (V-T3b): 画面側で集計できる回数系だけを数える (つかみ・投げ・
// 崖つかみ・飛び道具)。エンジン計測なしで数えられるものだけ。試合開始時に
// resetDetailStats() で初期化する。描画だけの話で、判定や勝敗には一切影響しない。
// N-FFA-UI: 3〜4人乱闘では人数分の配列にする (FighterGame.tsx と同じ形)。
const DETAIL_STATS = { grabs: [0, 0, 0, 0], throws: [0, 0, 0, 0], edgeGrabs: [0, 0, 0, 0], projectiles: [0, 0, 0, 0], groundAttacks: [0, 0, 0, 0], airAttacks: [0, 0, 0, 0], smashAttacks: [0, 0, 0, 0], maxLaunchSpeed: [0, 0, 0, 0], maxLauncherSpeed: [0, 0, 0, 0] };
// V-0906-8: シールド被弾フラッシュの前フレーム値＋残り時間 (fighter id →)。
const shieldPrevById = new Map<number, { shield: number; flashUntil: number }>();
// V-2106-6: SDI の表示用フラッシュ (fighter id → {方向, 開始時刻})。
const sdiFlashById = new Map<number, { dir: number; at: number }>();
function resetDetailStats(n = 2): void {
  // S-NEW24: 3〜4人乱闘では人数分の配列にする (2人なら従来通り [0, 0])。
  DETAIL_STATS.grabs = Array.from({ length: n }, () => 0);
  DETAIL_STATS.throws = Array.from({ length: n }, () => 0);
  DETAIL_STATS.edgeGrabs = Array.from({ length: n }, () => 0);
  DETAIL_STATS.projectiles = Array.from({ length: n }, () => 0);
  DETAIL_STATS.groundAttacks = Array.from({ length: n }, () => 0);
  DETAIL_STATS.airAttacks = Array.from({ length: n }, () => 0);
  DETAIL_STATS.smashAttacks = Array.from({ length: n }, () => 0);
  DETAIL_STATS.maxLaunchSpeed = Array.from({ length: n }, () => 0);
  DETAIL_STATS.maxLauncherSpeed = Array.from({ length: n }, () => 0);
}

// ONL-NEW-13: スマッシュタグ (最近対戦した相手の記録)。本家のスマッシュタグは
// 相手のタグそのものだが、xcord にはタグ機能が無いため、端末内に保存した
// 対戦記録 (相手・使用キャラ・勝敗) で代用する。サーバーには送らない。
type SmashTagEntry = { id: string; name: string; charId: string; charName: string; wins: number; losses: number; draws: number; lastPlayedAt: number };
const SMASH_TAGS_KEY = "xcord:fighter:smash-tags";
function loadSmashTags(): SmashTagEntry[] {
  try {
    if (typeof window === "undefined") return [];
    const raw = window.localStorage.getItem(SMASH_TAGS_KEY);
    if (!raw) return [];
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((e): e is SmashTagEntry => !!e && typeof (e as SmashTagEntry).id === "string" && typeof (e as SmashTagEntry).name === "string");
  } catch { return []; }
}
/** N-TAG-FFA: スマッシュタグの記録 (FFA 対応。本家 SmashWiki「Smash Tag」:
 * FFA では勝者のみ全員のタグを取得。2位以下は自分が倒した相手のタグのみ。
 * 最下位は取得なし。1v1 では従来通り相手のタグを取得)。
 * 「自分が倒した相手」は、相手の最後の KO イベントの by が自分であること
 * で判定する (koEvents の最終要素)。同点の順位はストック→KO数→与ダメージ
 * の順で決める (結果画面と同じ並び)。 */
function recordSmashTag(endInfo: { winner: number }, mySlot: number | null, state: { fighters: { name: string; charId: string; stocks: number; kos: number; dealt: number }[] } | null, opponentId: string | null, extra?: { opponentIdsBySlot?: Map<number, string>; koEvents?: { fighter: number; by: number | null }[] }): void {
  try {
    if (typeof window === "undefined") return;
    if (!state || !mySlot) return;
    const n = state.fighters.length;
    const myIdx = mySlot - 1;
    // 順位を計算する (ストック → KO数 → 与ダメージの順)。
    const order = state.fighters.map((_, i) => i).sort((a, b) => {
      const fa = state.fighters[a];
      const fb = state.fighters[b];
      if (fb.stocks !== fa.stocks) return fb.stocks - fa.stocks;
      if (fb.kos !== fa.kos) return fb.kos - fa.kos;
      return fb.dealt - fa.dealt;
    });
    const myRank = order.indexOf(myIdx) + 1;
    const isDraw = endInfo.winner === 0;
    const tags = loadSmashTags();
    const recordOne = (oppSlot: number) => {
      const opp = state.fighters[oppSlot - 1];
      if (!opp || !opp.name) return;
      const id = extra?.opponentIdsBySlot?.get(oppSlot) ?? (oppSlot === (mySlot === 1 ? 2 : 1) ? opponentId : null) ?? `name:${opp.name}`;
      const cur = tags.find((t) => t.id === id) ?? { id, name: opp.name, charId: opp.charId, charName: getCharacter(opp.charId as CharacterId).name, wins: 0, losses: 0, draws: 0, lastPlayedAt: 0 };
      cur.name = opp.name;
      cur.charId = opp.charId;
      cur.charName = getCharacter(opp.charId as CharacterId).name;
      if (isDraw) cur.draws += 1;
      else if (n === 2) {
        if (endInfo.winner === mySlot) cur.wins += 1;
        else cur.losses += 1;
      } else {
        // FFA: 記録した相手 = 倒した相手 (勝者が全員を記録する場合は全員が wins)。
        cur.wins += 1;
      }
      cur.lastPlayedAt = Date.now();
      const i = tags.findIndex((t) => t.id === id);
      if (i >= 0) tags[i] = cur;
      else tags.unshift(cur);
    };
    if (n <= 2) {
      const oppSlot = mySlot === 1 ? 2 : 1;
      recordOne(oppSlot);
    } else if (myRank === 1) {
      // 勝者は全員のタグを取得する。
      for (let s = 1; s <= n; s++) if (s !== mySlot) recordOne(s);
    } else if (myRank < n) {
      // 2位以下は自分が倒した相手のタグのみ (最後の KO の by が自分)。
      const events = extra?.koEvents ?? [];
      for (let s = 1; s <= n; s++) {
        if (s === mySlot) continue;
        let lastBy: number | null = null;
        for (const ev of events) if (ev.fighter === s) lastBy = ev.by;
        if (lastBy === mySlot) recordOne(s);
      }
    }
    // 最下位は取得なし。
    window.localStorage.setItem(SMASH_TAGS_KEY, JSON.stringify(tags.slice(0, 20)));
  } catch { /* 記録に失敗しても試合結果には影響しない */ }
}

/** N-TAG-ECON: ファイターのゴールド残高 (永続化)。本家 (SmashWiki「Smash Tag」)
 * ではタグは 12 ゴールドから始まり 1 勝ごとに +10。xcord のゴールドは
 * fighterGold (試合報酬の表示用) とは別に、ここで永続化する残高を持つ。
 * (fighterGold は localStorage に残高を持たないため、ここで新設する。) */
const FIGHTER_GOLD_KEY = "xcord:fighter:gold";
function loadFighterGold(): number {
  try {
    if (typeof window === "undefined") return 0;
    const n = Number(window.localStorage.getItem(FIGHTER_GOLD_KEY) ?? "0");
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch { return 0; }
}
function saveFighterGold(n: number): void {
  try { if (typeof window !== "undefined") window.localStorage.setItem(FIGHTER_GOLD_KEY, String(Math.max(0, Math.floor(n)))); } catch { /* 記録に失敗しても無視 */ }
}
/** N-TAG-ECON: タグを売却する。売値は 12 + 10 × 勝利数 (本家通り)。
 * 売却したタグは削除され、売値がゴールドに加算される。 */
function sellSmashTag(id: string): { sold: boolean; price: number; gold: number } {
  const gold = loadFighterGold();
  try {
    if (typeof window === "undefined") return { sold: false, price: 0, gold };
    const tags = loadSmashTags();
    const cur = tags.find((t) => t.id === id);
    if (!cur) return { sold: false, price: 0, gold };
    const price = 12 + 10 * (cur.wins ?? 0);
    const nextGold = gold + price;
    saveFighterGold(nextGold);
    window.localStorage.setItem(SMASH_TAGS_KEY, JSON.stringify(tags.filter((t) => t.id !== id)));
    return { sold: true, price, gold: nextGold };
  } catch { return { sold: false, price: 0, gold }; }
}
/** N-TAG-ECON: タグチャレンジ (本家 SmashWiki「Smash Tag」: 5個で 1000SP /
 * 10個で 2000SP / 50個で 3000SP)。xcord に SP はないため、報酬は
 * ゴールドで払う (1000 / 2000 / 3000G)。個数は集めたタグの種類数。 */
const TAG_CHALLENGES = [
  { count: 5, reward: 1000 },
  { count: 10, reward: 2000 },
  { count: 50, reward: 3000 },
] as const;
const TAG_CHALLENGES_KEY = "xcord:fighter:tag-challenges-claimed";
function loadClaimedTagChallenges(): number[] {
  try {
    if (typeof window === "undefined") return [];
    const raw = window.localStorage.getItem(TAG_CHALLENGES_KEY);
    if (!raw) return [];
    const arr: unknown = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((n): n is number => typeof n === "number") : [];
  } catch { return []; }
}
function claimTagChallenge(count: number): { ok: boolean; reward: number; gold: number } {
  const gold = loadFighterGold();
  const challenge = TAG_CHALLENGES.find((c) => c.count === count);
  if (!challenge) return { ok: false, reward: 0, gold };
  const claimed = loadClaimedTagChallenges();
  if (claimed.includes(count)) return { ok: false, reward: 0, gold };
  if (loadSmashTags().length < count) return { ok: false, reward: 0, gold };
  const nextGold = gold + challenge.reward;
  saveFighterGold(nextGold);
  try { if (typeof window !== "undefined") window.localStorage.setItem(TAG_CHALLENGES_KEY, JSON.stringify([...claimed, count])); } catch { /* ignore */ }
  return { ok: true, reward: challenge.reward, gold: nextGold };
}

/** N-REPLAY-ONL: オンラインリプレイ (スナップショット方式)。ローカル v1 の
 * 入力ペア再シミュレーションは使えない (相手の入力がクライアントに無い) ため、
 * スナップショットを 6 ティックごと (約 5Hz) にサンプリングして保存する。
 * 1 フレームは { t, p: [x, y, dmg, stocks, grounded] × 人数 }。再生は保存された
 * スナップショットを stateRef に流し込み、既存のキャンバス描画で再生する。
 * 最大 10 件まで保存する (localStorage の容量対策)。 */
type OnlineReplayFrame = { t: number; p: [number, number, number, number, boolean][] };
type OnlineReplayMeta = { matchId: string; stageId: string; chars: { slot: number; charId: CharacterId; name: string }[]; winner: number; recordedAt: number };
type OnlineReplayEntry = OnlineReplayMeta & { frames: OnlineReplayFrame[] };
const ONLINE_REPLAYS_KEY = "xcord.replays.online.v1";
// N-REPLAY-ONL2: オンラインリプレイの保存上限を 5 件から 10 件に上げる
// (スナップショット 1件は数十KB 程度で、10件でも localStorage に収まる)。
const ONLINE_REPLAYS_MAX = 10;
function loadOnlineReplays(): OnlineReplayEntry[] {
  try {
    if (typeof window === "undefined") return [];
    const raw = window.localStorage.getItem(ONLINE_REPLAYS_KEY);
    if (!raw) return [];
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((e): e is OnlineReplayEntry => !!e && typeof (e as OnlineReplayEntry).matchId === "string" && Array.isArray((e as OnlineReplayEntry).frames));
  } catch { return []; }
}
function saveOnlineReplay(entry: OnlineReplayEntry): OnlineReplayEntry[] {
  try {
    if (typeof window === "undefined") return [];
    const list = loadOnlineReplays().filter((e) => e.matchId !== entry.matchId);
    const next = [entry, ...list].slice(0, ONLINE_REPLAYS_MAX);
    window.localStorage.setItem(ONLINE_REPLAYS_KEY, JSON.stringify(next));
    return next;
  } catch { return loadOnlineReplays(); }
}
function deleteOnlineReplay(matchId: string): OnlineReplayEntry[] {
  try {
    if (typeof window === "undefined") return [];
    const next = loadOnlineReplays().filter((e) => e.matchId !== matchId);
    window.localStorage.setItem(ONLINE_REPLAYS_KEY, JSON.stringify(next));
    return next;
  } catch { return loadOnlineReplays(); }
}

// ONL-NEW-8: 秒を m:ss にする (結果画面の地上/空中時間用)。
function fmtStatTime(s: number): string {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
}

type ThrowDir = "up" | "down" | "fwd" | "back";
const spinStateById = new Map<number, { lastT: number; angle: number }>();
const prevGrabById = new Map<number, number | null>();
const throwFlashById = new Map<number, { at: number; dir: ThrowDir }>();
// 直近のヒット (被弾フラッシュの大きさ用。ダメージが大きいほど白い閃光を大きく・濃くする)。
const hitFlashById = new Map<number, { at: number; damage: number }>();
// フットストゥールの接触フラッシュ (踏んだ瞬間の 0.15 秒だけ白く光る。描画のみ)。
const footstoolFlashById = new Map<number, { at: number }>();
// V-2911-NEW183: ファントム・フットスツールの黄色いジャンプサークル用
// (踏んだ瞬間に記録し 0.3 秒だけ描く。エンジンの phantomFootstool フラグは共有済み)。
const phantomFootstoolById = new Map<number, { at: number }>();
// カービィのストーンの形態 (K-35。本家は 6 形態からランダム。描画のみ。ストーン
// 開始時に決め、終わるまで同じ形態。ファイターごとに保持)。
const kirbyStoneFormById = new Map<number, number>();
// リフレクターの反射フラッシュ (反射した瞬間の 0.25 秒だけ六角形が白く光る。描画のみ)。
const reflectFlashById = new Map<number, { at: number }>();
// 飛び道具の前フレームの所有者 (反射検出用)。
const prevProjOwnerById = new Map<number, number>();
// 振り向きモーション (向きが反転した瞬間から 8F=0.13 秒かけて体をひねる。
// 描画のみ。向きが変わった瞬間の向きと時刻を覚え、drawFighter が scaleX を潰して戻す)。
const turnAnimById = new Map<number, { at: number; from: 1 | -1 }>();
const prevFacingById = new Map<number, 1 | -1>();

// タンブル回転角 (360°スピン)。吹っ飛びが強いほど速く回る。吹っ飛びが終われば
// 一番近い真上 (2π の倍数) に戻して、着地で急に回転が戻らないようにする。
function tumbleSpinAngle(f: MatchState["fighters"][number], t: number): number {
  const spd = Math.hypot(f.vx, f.vy);
  // V-1706-12: シールドブレイクの跳ね上がり中もタンブルで回る (本家: 跳ねて
  // タンブルで地面に倒れる。エンジンは vy=-1156 で跳ね上げるが hitstun は
  // 立たないため、shieldBreak 中の空中もタンブル条件に入れる)。
  const tumbling = !f.grounded && (f.hitstun > 0 || f.shieldBreak > 0) && f.respawn <= 0 && spd > 380;
  let s = spinStateById.get(f.id);
  if (!s) { s = { lastT: t, angle: 0 }; spinStateById.set(f.id, s); }
  const dt = Math.min(0.05, Math.max(0, t - s.lastT));
  s.lastT = t;
  if (tumbling) {
    const amt = Math.min(1, Math.max(0, (spd - 380) / 220));
    const dir = f.vx !== 0 ? Math.sign(f.vx) : f.facing;
    // S-NEW18 のけぞり (本家 Reeling / DamageFlyRoll): 螺旋 (helix) は
    // 通常のタンブルより目に見えて速く回るため、角速度を 1.6 倍にする。
    // (本家の螺旋は 3D の回転で 2D への正確な換算値は存在しないため近似値。
    // 1.6 倍はタンブル 9 rad/s に対し約 14.4 rad/s ≒ 2.3 回転/秒。)
    const reelMult = f.reeling ? 1.6 : 1;
    s.angle += dir * dt * 9 * amt * reelMult;
  } else {
    s.angle = Math.round(s.angle / (Math.PI * 2)) * Math.PI * 2;
  }
  return s.angle;
}

// 投げの検出 (描画のみ): つかみが外れた瞬間、相手の吹っ飛びから投げ方向を記録する。
// タイムアウト/もがき抜け (ヒットストゥン 0.25・軽い押し出し) は投げではないので除外する。
function detectThrowFlash(m: MatchState) {
  m.fighters.forEach((f) => {
    const prev = prevGrabById.get(f.id);
    const idx = m.fighters.findIndex((x) => x.id === f.id);
    // V-T3b: つかみ開始 (grabbing の立ち上がり) と投げ成立を数える。
    if (prev == null && f.grabbing != null && idx >= 0) DETAIL_STATS.grabs[idx] += 1;
    if (prev != null && f.grabbing == null) {
      const victim = m.fighters.find((o) => o.id === prev);
      if (victim && victim.hitstun >= 0.35) {
        const dir: ThrowDir = victim.vy <= -500 ? "up" : Math.abs(victim.vx) >= 400 ? (victim.vx * f.facing > 0 ? "fwd" : "back") : "down";
        throwFlashById.set(f.id, { at: m.time, dir });
        if (idx >= 0) DETAIL_STATS.throws[idx] += 1;
      }
    }
    prevGrabById.set(f.id, f.grabbing);
  });
}
// V-0906-NEW3: 地上攻撃・空中攻撃・スマッシュ攻撃の回数と最大ふっとび速度を数える
// (結果画面の本家 26 項目用。エンジン側の集計がないため DETAIL_STATS と同じ
// UI 側の前フレーム比較で数える。描画だけの話で、判定や勝敗には一切影響しない)。
// 分類: スマッシュ種別→スマッシュ攻撃、空中技種別→空中攻撃、それ以外は地上にいれば
// 地上攻撃・空中にいれば空中攻撃。ふっとび速度は px/s を 50 (LAUNCH_PX_PER_METER)
// で割って m/s にする (エンジンの maxLaunchDist と同じ換算)。
// 最大ふっとばし速度は与えた側に付ける (ヒット処理側で入れるためここでは付けない)。
const prevAttackKindById = new Map<number, string | null>();
function detectAttackStats(m: MatchState) {
  m.fighters.forEach((f, idx) => {
    const kind = f.attack?.kind ?? null;
    const prev = prevAttackKindById.get(f.id);
    if (prev == null && kind != null) {
      if (kind === "fsmash" || kind === "usmash" || kind === "dsmash") DETAIL_STATS.smashAttacks[idx] += 1;
      else if (kind === "nair" || kind === "fair" || kind === "bair" || kind === "uair" || kind === "dair") DETAIL_STATS.airAttacks[idx] += 1;
      else if (f.grounded) DETAIL_STATS.groundAttacks[idx] += 1;
      else DETAIL_STATS.airAttacks[idx] += 1;
    }
    prevAttackKindById.set(f.id, kind);
    // ふっとび中の最大速度 (ヒットストゥン中またはタンブル中)。
    if ((f.hitstun > 0 || !!f.tumble) && f.stocks > 0) {
      const spd = Math.hypot(f.vx, f.vy) / 50;
      if (spd > DETAIL_STATS.maxLaunchSpeed[idx]) DETAIL_STATS.maxLaunchSpeed[idx] = spd;
    }
  });
}

// リフレクターの反射検出 (描画のみ): 飛び道具の所有者が反射中のファイターに
// 変わった瞬間、reflectFlashById を立てる。render() が毎フレーム呼ぶ。
function detectReflectFlash(m: MatchState) {
  for (const p of m.projectiles ?? []) {
    const old = prevProjOwnerById.get(p.id);
    // V-T3b: 新しい飛び道具 (初出の id) を所有者ごとに数える。
    if (old == null) {
      const pIdx = m.fighters.findIndex((x) => x.id === p.owner);
      if (pIdx >= 0) DETAIL_STATS.projectiles[pIdx] += 1;
    }
    if (old != null && old !== p.owner) {
      const f = m.fighters.find((x) => x.id === p.owner);
      if (f?.attack?.behavior === "reflector") {
        const def = attackDefOf(f, f.attack.kind);
        if (f.attack.t >= def.startup && f.attack.t <= def.startup + def.active) {
          reflectFlashById.set(f.id, { at: m.time });
        }
      }
    }
    prevProjOwnerById.set(p.id, p.owner);
  }
  for (const id of [...prevProjOwnerById.keys()]) {
    if (!m.projectiles?.some((p) => p.id === id)) prevProjOwnerById.delete(id);
  }
}

// ファイターの影 (疑似3D): 真下の足場に落ちる楕円の影。黒の半透明のみ
// (白く光らない)。高く飛ぶほど小さく・薄く、着地近くでは大きく・濃い。
// ステージ外 (真下に足場がない) には出さない。platforms が無いときは
// 足元にだけ出す (旧仕様と同じ見た目)。
function drawProjectiles(ctx: Ctx, m: MatchState) {
  for (const p of m.projectiles) {
    ctx.save();
    if (p.kind === "fireball") {
      ctx.fillStyle = "#ff7b00";
      circle(ctx, p.x, p.y, p.radius);
      ctx.fillStyle = "#ffd60a";
      circle(ctx, p.x, p.y, p.radius * 0.55);
    } else if (p.kind === "arrow") {
      const a = Math.atan2(p.vy, p.vx);
      ctx.translate(p.x, p.y);
      ctx.rotate(a);
      ctx.strokeStyle = "#dfe6f3";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-22, 0);
      ctx.lineTo(18, 0);
      ctx.stroke();
      ctx.fillStyle = "#ffd60a";
      ctx.beginPath();
      ctx.moveTo(24, 0);
      ctx.lineTo(12, -6);
      ctx.lineTo(12, 6);
      ctx.closePath();
      ctx.fill();
    } else if (p.kind === "boomerang") {
      ctx.translate(p.x, p.y);
      ctx.rotate(m.time * 14);
      ctx.fillStyle = "#ffd60a";
      ctx.fillRect(-20, -4, 40, 8);
      ctx.fillRect(-4, -20, 8, 40);
    } else if (p.kind === "crown") {
      // 王冠 (本家クラウナーラン): 回転しながら飛ぶ。頭・落とし物と同じ描画。
      drawCrown(ctx, p.x, p.y, 15, m.time * 14);
    } else if (p.kind === "cannonball") {
      // 砲弾 (本家ブランダーバス): 鉄球。発射直後は砲口の白い煙が少しだけ出る
      // (寿命 2.0 秒のため life > 1.9 で発射直後 0.1 秒。旧 2.3 は寿命より長く煙が出なかった。K6)。
      if (p.life > 1.9) {
        ctx.fillStyle = "rgba(255,255,255,0.28)";
        circle(ctx, p.x - p.vx * 0.03, p.y - 4, 7);
        ctx.fillStyle = "rgba(255,255,255,0.18)";
        circle(ctx, p.x - p.vx * 0.05, p.y + 2, 10);
      }
      drawCannonball(ctx, p.x, p.y, p.radius);
    } else if (p.kind === "bomb") {
      ctx.fillStyle = "#141226";
      circle(ctx, p.x, p.y, p.radius);
      ctx.fillStyle = "#ffd60a";
      drawStar(ctx, p.x + 8, p.y - p.radius - 2, 6, 2.5, 5);
      ctx.strokeStyle = "#8d5524";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - p.radius);
      ctx.lineTo(p.x + 8, p.y - p.radius - 4);
      ctx.stroke();
    } else if (p.kind === "thunderJolt") {
      ctx.fillStyle = "#ffd60a";
      circle(ctx, p.x, p.y, p.radius);
      ctx.strokeStyle = "#fff3a3";
      ctx.lineWidth = 2;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + m.time * 6;
        ctx.beginPath();
        ctx.moveTo(p.x + Math.cos(a) * p.radius * 0.7, p.y + Math.sin(a) * p.radius * 0.7);
        ctx.lineTo(p.x + Math.cos(a) * (p.radius + 7), p.y + Math.sin(a) * (p.radius + 7));
        ctx.stroke();
      }
    } else if (p.kind === "thunderBolt") {
      // サンダーボルト (P-19: 本家は暗灰色の雲が雷の間だけ存在し、雲から対象まで
      // ボルトが届く。旧は雲なし・ボルトも 100px で雲 (430px 上) から届かず)。
      // 雲: 暗灰色の塊 (ピカチュウの真上・p.cloudY)。飛翔体が生きている間だけ
      // 描かれるため、雷が落ちている間だけ存在する。
      const cloudY = p.cloudY ?? p.y - 430;
      ctx.fillStyle = "#2c2f38";
      ellipse(ctx, p.x - 18, cloudY + 3, 22, 11);
      ellipse(ctx, p.x + 18, cloudY + 4, 20, 10);
      ctx.fillStyle = "#3a3f4a";
      ellipse(ctx, p.x, cloudY, 36, 15);
      ctx.fillStyle = "#4a505c";
      ellipse(ctx, p.x, cloudY + 6, 26, 8);
      // ボルト: 雲の下からボルトの先端 (p.y) まで届くジグザグ。雲から対象まで。
      const topY = cloudY + 8;
      const span = Math.max(60, Math.min(500, p.y - topY));
      const wob = Math.sin(m.time * 28 + p.x * 0.7) * 3;
      const pts: [number, number][] = [
        [0, topY], [-12 + wob, topY + span * 0.25], [10 - wob, topY + span * 0.5],
        [-8 + wob, topY + span * 0.75], [0, p.y],
      ];
      // C-BEAM1: round の角＋グロー層で滑らかにする。
      const layers: [string, number][] = [["rgba(255,224,102,0.35)", 12], ["#ffe066", 7], ["#ffffff", 2.5]];
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (const [color, w] of layers) {
        ctx.strokeStyle = color;
        ctx.lineWidth = w;
        ctx.beginPath();
        ctx.moveTo(p.x + pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(p.x + pts[i][0], pts[i][1]);
        ctx.stroke();
      }
    } else if (p.kind === "star") {
      ctx.fillStyle = "#ffd60a";
      drawStar(ctx, p.x, p.y, p.radius + 6, p.radius * 0.45, 5);
      ctx.fillStyle = "#ffffff";
      drawStar(ctx, p.x, p.y, p.radius * 0.45, p.radius * 0.2, 5);
    } else if (p.kind === "blaster" && p.devil) {
      // デビルブラスター (K-NB-BEAM: 本家は額のデビルアイから放つ太い紫の
      // ビーム。フォックスの小さいブラスター弾とは devil フラグで描き分ける
      // (kind は描画のため "blaster" のまま。fix-check §65 が kind を見る)。
      // 奥行き: 遠景層 (太く・薄く・少しずらして長く引く) → 中層 (本体の
      // グラデーション＋ハロー) → 近景層 (白い芯＋先端フレア) の 3 層で、
      // 奥から手前へ伸びる立体感を出す。残像は 3 つ)。
      const a = Math.atan2(p.vy, p.vx);
      const hx = Math.cos(a), hy = Math.sin(a);
      // 進行方向の法線 (奥行き層のずれ用)
      const nx = -hy, ny = hx;
      const len = Math.max(26, p.radius * 1.6);
      ctx.lineCap = "round";
      // 遠景層 (奥のビーム: 太く・薄く・法線方向に 6px ずらし、残像を長く引く)
      ctx.globalAlpha = 0.18;
      ctx.strokeStyle = "#a855f7";
      ctx.lineWidth = 12;
      ctx.beginPath();
      ctx.moveTo(p.x - hx * 34 + nx * 6, p.y - hy * 34 + ny * 6);
      ctx.lineTo(p.x + hx * len * 0.7 + nx * 6, p.y + hy * len * 0.7 + ny * 6);
      ctx.stroke();
      ctx.globalAlpha = 0.1;
      ctx.beginPath();
      ctx.moveTo(p.x - hx * 58 + nx * 6, p.y - hy * 58 + ny * 6);
      ctx.lineTo(p.x + hx * len * 0.5 + nx * 6, p.y + hy * len * 0.5 + ny * 6);
      ctx.stroke();
      ctx.globalAlpha = 1;
      // ハロー (柔らかい紫の発光)
      const dhalo = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, len * 1.1);
      dhalo.addColorStop(0, "rgba(168,85,247,0.45)");
      dhalo.addColorStop(1, "rgba(168,85,247,0)");
      ctx.fillStyle = dhalo;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, len * 1.1, len * 0.55, a, 0, Math.PI * 2);
      ctx.fill();
      // 中層 (本体: 紫→マゼンタのグラデーションの太い線)
      const dgrad = ctx.createLinearGradient(p.x - hx * len / 2, p.y - hy * len / 2, p.x + hx * len / 2, p.y + hy * len / 2);
      dgrad.addColorStop(0, "#c084fc");
      dgrad.addColorStop(1, "#ff2e63");
      ctx.strokeStyle = dgrad;
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.moveTo(p.x - hx * len / 2, p.y - hy * len / 2);
      ctx.lineTo(p.x + hx * len / 2, p.y + hy * len / 2);
      ctx.stroke();
      // 残像 (速度と逆向きに 2 つ、薄く)
      ctx.globalAlpha = 0.3;
      ctx.strokeStyle = "#ff2e63";
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(p.x - hx * 18, p.y - hy * 18);
      ctx.lineTo(p.x - hx * 18 + hx * len, p.y - hy * 18 + hy * len);
      ctx.stroke();
      ctx.globalAlpha = 0.15;
      ctx.beginPath();
      ctx.moveTo(p.x - hx * 34, p.y - hy * 34);
      ctx.lineTo(p.x - hx * 34 + hx * len, p.y - hy * 34 + hy * len);
      ctx.stroke();
      ctx.globalAlpha = 1;
      // 近景層 (芯: 白〜薄紫の明るい線)
      ctx.strokeStyle = "#f5e9ff";
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(p.x - hx * len / 2, p.y - hy * len / 2);
      ctx.lineTo(p.x + hx * len / 2, p.y + hy * len / 2);
      ctx.stroke();
      // 先端フレア (進行方向の先端で光るハロー＋白い芯の点)
      const tipX = p.x + hx * len / 2, tipY = p.y + hy * len / 2;
      const tglow = ctx.createRadialGradient(tipX, tipY, 0, tipX, tipY, 16);
      tglow.addColorStop(0, "rgba(255,255,255,0.95)");
      tglow.addColorStop(0.4, "rgba(255,46,99,0.55)");
      tglow.addColorStop(1, "rgba(255,46,99,0)");
      ctx.fillStyle = tglow;
      ctx.beginPath();
      ctx.arc(tipX, tipY, 16, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      circle(ctx, tipX, tipY, 3);
    } else if (p.kind === "blaster") {
      // ブラスター (C-BEAM1: 本家はピンクの光弾＋明るい芯＋残像。旧はベタ塗り楕円
      // 2 層のみで輪郭が硬く、斜め弾 (デビルブラスター) も横向き固定だった。
      // 進行方向へ回転させ、グラデーション＋残像＋ハローで滑らかにする)。
      const a = Math.atan2(p.vy, p.vx);
      const hx = Math.cos(a), hy = Math.sin(a);
      const len = Math.max(14, p.radius * 1.4);
      ctx.lineCap = "round";
      // 残像 (速度と逆向きに 2 つ、薄く)
      ctx.globalAlpha = 0.25;
      ctx.strokeStyle = "#ff2e63";
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(p.x - hx * 14, p.y - hy * 14);
      ctx.lineTo(p.x - hx * 14 + hx * len, p.y - hy * 14 + hy * len);
      ctx.stroke();
      ctx.globalAlpha = 0.12;
      ctx.beginPath();
      ctx.moveTo(p.x - hx * 26, p.y - hy * 26);
      ctx.lineTo(p.x - hx * 26 + hx * len, p.y - hy * 26 + hy * len);
      ctx.stroke();
      ctx.globalAlpha = 1;
      // ハロー (柔らかい発光)
      const halo = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, len * 0.9);
      halo.addColorStop(0, "rgba(255,46,99,0.35)");
      halo.addColorStop(1, "rgba(255,46,99,0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, len * 0.9, len * 0.45, a, 0, Math.PI * 2);
      ctx.fill();
      // 本体 (グラデーションの線、丸端)
      const grad = ctx.createLinearGradient(p.x - hx * len / 2, p.y - hy * len / 2, p.x + hx * len / 2, p.y + hy * len / 2);
      grad.addColorStop(0, "#ff7aa8");
      grad.addColorStop(1, "#ff2e63");
      ctx.strokeStyle = grad;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(p.x - hx * len / 2, p.y - hy * len / 2);
      ctx.lineTo(p.x + hx * len / 2, p.y + hy * len / 2);
      ctx.stroke();
      // 芯 (白〜薄ピンク)
      ctx.strokeStyle = "#ffe9f2";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(p.x - hx * len / 2, p.y - hy * len / 2);
      ctx.lineTo(p.x + hx * len / 2, p.y + hy * len / 2);
      ctx.stroke();
    } else if (p.kind === "wave") {
      // K-34: カービィのファイナルカッターの波は、低く幅広い淡青〜白の三日月。
      // 進行方向を向く (staleKind "upB" のときだけ。リンクの剣ビームは従来通り)。
      if (p.staleKind === "upB") {
        const dir = p.vx >= 0 ? 1 : -1;
        const r = p.radius + 8;
        ctx.lineCap = "round";
        // 外側の淡青い弧
        ctx.strokeStyle = "rgba(165,216,255,0.95)";
        ctx.lineWidth = 7;
        ctx.beginPath();
        ctx.arc(p.x, p.y - 6, r, dir > 0 ? -1.1 : Math.PI - 1.1, dir > 0 ? 1.1 : Math.PI + 1.1);
        ctx.stroke();
        // 内側の白い弧 (三日月の形にする)
        ctx.strokeStyle = "rgba(255,255,255,0.95)";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(p.x, p.y - 2, r * 0.82, dir > 0 ? -0.9 : Math.PI - 0.9, dir > 0 ? 0.9 : Math.PI + 0.9);
        ctx.stroke();
        ctx.fillStyle = "rgba(255,255,255,0.85)";
        circle(ctx, p.x, p.y - 4, 4);
      } else {
        ctx.strokeStyle = "rgba(165,216,255,0.9)";
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius + 8, -0.9, 0.9);
        ctx.stroke();
        ctx.fillStyle = "rgba(255,255,255,0.85)";
        circle(ctx, p.x, p.y, 5);
      }
    } else if (p.kind === "chargeShot") {
      // チャージショット (V-E26 / C-BEAM1 / 本家: 緑白く光るエネルギー弾。ため量で大きくなる。
      // 旧は同心円 3 層のベタ塗りで段差があった。放射グラデーション 1 枚＋微パルスにする)。
      const r = p.radius;
      const pulse = 1 + 0.03 * Math.sin(m.time * 20);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 1.6);
      g.addColorStop(0, "#ffffff");
      g.addColorStop(0.35, "#c8ffd9");
      g.addColorStop(0.7, "rgba(120,255,170,0.55)");
      g.addColorStop(1, "rgba(120,255,170,0)");
      ctx.fillStyle = g;
      circle(ctx, p.x, p.y, r * 1.6 * pulse);
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      circle(ctx, p.x, p.y, r * 0.55);
    } else if (p.kind === "homingMissile") {
      // ホーミングミサイル (V-E26 / 本家: 灰色の小ミサイル、赤い先端)。
      const a = Math.atan2(p.vy, p.vx);
      ctx.translate(p.x, p.y);
      ctx.rotate(a);
      ctx.fillStyle = "#9aa0a6";
      ctx.fillRect(-14, -4, 24, 8);
      ctx.fillStyle = "#ff3b30";
      ctx.beginPath();
      ctx.moveTo(16, 0);
      ctx.lineTo(8, -5);
      ctx.lineTo(8, 5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#ffd60a";
      circle(ctx, -14, 0, 3);
    } else if (p.kind === "superMissile") {
      // スーパーミサイル (V-E26 / 本家: 緑の大型ミサイル)。
      const a = Math.atan2(p.vy, p.vx);
      ctx.translate(p.x, p.y);
      ctx.rotate(a);
      ctx.fillStyle = "#2f9e44";
      ctx.fillRect(-18, -6, 30, 12);
      ctx.fillStyle = "#ffd60a";
      ctx.beginPath();
      ctx.moveTo(20, 0);
      ctx.lineTo(10, -7);
      ctx.lineTo(10, 7);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#ff7b00";
      circle(ctx, -18, 0, 4);
    } else if (p.kind === "egg") {
      // タマゴ投げ (V-E26 / 本家: 緑の斑点のある白いタマゴ)。
      ctx.fillStyle = "#ffffff";
      ellipse(ctx, p.x, p.y, p.radius * 0.85, p.radius);
      ctx.fillStyle = "#2f9e44";
      circle(ctx, p.x - p.radius * 0.3, p.y - p.radius * 0.35, p.radius * 0.22);
      circle(ctx, p.x + p.radius * 0.35, p.y + p.radius * 0.1, p.radius * 0.18);
      circle(ctx, p.x - p.radius * 0.1, p.y + p.radius * 0.45, p.radius * 0.15);
    } else if (p.kind === "gyro") {
      // ジャイロ (本家: 回転する銀色のコマ。ため量で大きくなる)。
      drawGyro(ctx, p.x, p.y, p.radius * 0.9, m.time * 14);
    } else if (p.kind === "roboBeam") {
      // ロボビーム (本家: 目から放つ青白い光弾。スーパー (15%) は大きく光る)。
      const a = Math.atan2(p.vy, p.vx);
      const hx = Math.cos(a), hy = Math.sin(a);
      const len = Math.max(16, p.radius * 1.5);
      ctx.lineCap = "round";
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, len);
      g.addColorStop(0, "rgba(190,242,255,0.9)");
      g.addColorStop(1, "rgba(56,189,248,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, len, len * 0.4, a, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#e0f2fe";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(p.x - hx * len / 2, p.y - hy * len / 2);
      ctx.lineTo(p.x + hx * len / 2, p.y + hy * len / 2);
      ctx.stroke();
    }

    ctx.restore();
  }
}

function drawFighterShadow(ctx: CanvasRenderingContext2D, f: MatchState["fighters"][number], platforms?: StagePlatform[], shadowAlpha = 0.32): void {
  const cx = f.x + f.w / 2;
  const feetY = f.y + f.h;
  let surfaceY: number | null = null;
  if (platforms) {
    let best: number | null = null;
    for (const p of platforms) {
      if (cx < p.x - 10 || cx > p.x + p.w + 10) continue;
      if (p.y < feetY - 2) continue;
      if (best === null || p.y < best) best = p.y;
    }
    surfaceY = best;
  }
  if (surfaceY === null) {
    if (!f.grounded) return;
    surfaceY = feetY;
  }
  const h = Math.max(0, surfaceY - feetY);
  if (h > 700) return;
  const t = Math.min(1, h / 550);
  const scale = 1 - 0.6 * t;
  const alpha = shadowAlpha * (1 - 0.75 * t);
  // 色味・CGラウンド: 平たい楕円ではなく radial-gradient の柔らかい影にする
  // （CG的なぼかし。中心が濃く縁へ滑らかに消える）。
  ctx.save();
  ctx.translate(cx, surfaceY + 4);
  ctx.scale(f.w * 0.68 * scale, 8 * scale);
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  grad.addColorStop(0, `rgba(0,0,0,${alpha.toFixed(3)})`);
  grad.addColorStop(0.7, `rgba(0,0,0,${(alpha * 0.45).toFixed(3)})`);
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// V-1706-21: ファイターのオーバーレイだけを描く (シールドバブル・シールドブレイクの
// 星・急降下の星・プレイヤーマーカー・高%表示)。drawFighter の末尾から分離。
// 3D 表示では drawFighter 本体を飛ばすが、オーバーレイだけは 2D キャンバスで
// 重ねて描く (WebGL キャンバスの上に 2D キャンバスがあるため位置は合う)。
// 剣の軌跡・攻撃ポーズのオーバーレイは drawFighter 本体に絡むため今回は対象外。
/** V-2201-NEW1: 首位のファイター (本家 SmashWiki「List of tips (SSBU)/Techniques」:
    乱闘で首位のファイターが時々光る。ストック数→ダメージ% (低い方) →KO数で決め、
    タイなら首位なし。サドンデス・試合終了・カウントダウン中は光らない)。 */
function firstPlaceFighterId(m: MatchState): number | null {
  if (m.suddenDeath || m.over || m.countdown > 0) return null;
  const alive = m.fighters.filter((f) => f.stocks > 0);
  if (alive.length < 2) return null;
  const sorted = [...alive].sort((a, b) => (b.stocks - a.stocks) || (a.damage - b.damage) || (b.kos - a.kos));
  const top = sorted[0];
  const second = sorted[1];
  if (top.stocks === second.stocks && top.damage === second.damage && top.kos === second.kos) return null;
  return top.id;
}

function drawFighterOverlays(ctx: Ctx, f: MatchState["fighters"][number], t: number, playerColor: string, stars = 0, isFirst = false, hideMarker = false): void {
  const cx = f.x + f.w / 2;
  const cy = f.y + f.h / 2;
  // V-2201-NEW1: 首位の輝き (本家: 乱闘で首位のファイターが時々光る。7 秒周期で
  // 約 2.2 秒だけ金色に光る。周期・持続は判断値)。
  if (isFirst) {
    const cyc = (((t % 7) + 7) % 7);
    if (cyc < 2.2) {
      const ga = Math.sin((cyc / 2.2) * Math.PI);
      ctx.save();
      ctx.globalAlpha = 0.5 * ga;
      const gg = ctx.createRadialGradient(cx, cy, 0, cx, cy, f.h * 1.05);
      gg.addColorStop(0, "rgba(255,215,0,0.55)");
      gg.addColorStop(0.6, "rgba(255,190,0,0.22)");
      gg.addColorStop(1, "rgba(255,190,0,0)");
      ctx.fillStyle = gg;
      ctx.beginPath();
      ctx.arc(cx, cy, f.h * 1.05, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.55 * ga;
      ctx.strokeStyle = "#ffd60a";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(cx, cy, f.w * 0.68, f.h * 0.55, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }
  // V-0906-8: シールド被弾フラッシュの更新 (残量が 0.5 以上減ったら 0.18 秒光る)。
  const prevShield = shieldPrevById.get(f.id);
  let shieldFlashUntil = prevShield?.flashUntil ?? 0;
  if (f.shielding && prevShield != null && prevShield.shield - f.shield > 0.5) {
    shieldFlashUntil = t + 0.18;
  }
  shieldPrevById.set(f.id, { shield: f.shield, flashUntil: shieldFlashUntil });
  // シールドバブル (196Z3 1-1 P1。本家は球体: 半径 = shield_radius u から換算
  // (u - 0.45) × 5.6 px。残量で小さくなる (0.15 + 0.85 × 残量)。旧: 楕円で
  // 横 +30%・縦 +51% 大きかった。V-B5: プレイヤー色。CPU は呼び出し側でグレー)。
  if (f.shielding) {
    // V-0906-8: ヨッシーはシールドが卵になる (本家 Ultimate)。
    const isEgg = f.charId === "yoshi";
    // N-0906-M: 卵は縮まない (本家 SmashWiki「Shield」: 卵は縮まず、残量低下で
    // 徐々に黒くなる)。通常のバブルだけ残量で小さくなる。
    const shieldR = isEgg ? (getCharacter(f.charId).shieldR ?? f.w * 0.96) : (getCharacter(f.charId).shieldR ?? f.w * 0.96) * (0.15 + 0.85 * (f.shield / 100));
    ctx.save();
    ctx.globalAlpha = 0.25 + (f.shield / 100) * 0.25;
    if (isEgg) {
      // 卵は縦長の白い楕円＋緑の斑点。残量が減ると白→黒へ暗くなり、0 で真っ黒
      // (N-0906-M。本家 SmashWiki「Shield」。旧は 0.55 の灰色止まりだった)。
      // 残量が減るほど不透明になり、緑の斑点も一緒に消えていく。
      const eggShade = f.shield / 100;
      ctx.globalAlpha = 0.85 + (1 - f.shield / 100) * 0.15;
      ctx.fillStyle = `rgb(${Math.round(255 * eggShade)},${Math.round(255 * eggShade)},${Math.round(250 * eggShade)})`;
      ctx.beginPath();
      ctx.ellipse(cx, cy, shieldR * 0.82, shieldR * 1.08, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(46,160,67,${(f.shield / 100) * 0.8})`;
      const spots: Array<[number, number, number]> = [[-0.35, -0.45, 0.16], [0.3, -0.2, 0.13], [-0.1, 0.25, 0.18], [0.38, 0.4, 0.12]];
      for (const [ox, oy, or] of spots) {
        ctx.beginPath();
        ctx.arc(cx + ox * shieldR, cy + oy * shieldR, or * shieldR, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      ctx.fillStyle = playerColor;
      ctx.beginPath();
      ctx.arc(cx, cy, shieldR, 0, Math.PI * 2);
      ctx.fill();
    }
    // V-0906-12: 静電気テクスチャ (本家 Ultimate: 残量が減ると市松の静電気が
    // 出る。割れのヒビではない)。残量 50 未満で泡の中に白い市松を描く。
    // 残量が減るほど濃く、位相がチラつく (ノイズのチラつき)。
    // 卵のときは楕円でクリップする。
    if (f.shield < 50) {
      ctx.save();
      ctx.beginPath();
      if (isEgg) ctx.ellipse(cx, cy, shieldR * 0.82, shieldR * 1.08, 0, 0, Math.PI * 2);
      else ctx.arc(cx, cy, shieldR, 0, Math.PI * 2);
      ctx.clip();
      const cell = 9;
      const staticA = 0.10 + (1 - f.shield / 50) * 0.25;
      const phase = Math.floor(t * 10) % 2;
      ctx.fillStyle = "#ffffff";
      const gx0 = Math.floor((cx - shieldR) / cell) * cell;
      const gy0 = Math.floor((cy - shieldR) / cell) * cell;
      for (let gx = gx0; gx < cx + shieldR; gx += cell) {
        for (let gy = gy0; gy < cy + shieldR; gy += cell) {
          if ((((gx / cell + gy / cell + phase) % 2) + 2) % 2 === 0) {
            ctx.globalAlpha = staticA;
            ctx.fillRect(gx, gy, cell, cell);
          }
        }
      }
      ctx.restore();
    }
    // V-0906-8: シールド被弾時の光る円 (本家: 被弾の瞬間にシールドが光る)。
    if (shieldFlashUntil > t) {
      const fa = (shieldFlashUntil - t) / 0.18;
      ctx.save();
      ctx.globalAlpha = 0.6 * fa;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 4;
      ctx.beginPath();
      if (isEgg) ctx.ellipse(cx, cy, shieldR * 0.82 + 4, shieldR * 1.08 + 4, 0, 0, Math.PI * 2);
      else ctx.arc(cx, cy, shieldR + 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }
  // シールドブレイクの星＋ハロー (V-1706-12 訂正: 本家 Ultimate は頭上に星2個＋
  // オレンジのハロー。旧は星3個でハローなし。stars 引数で駆動。0.75±0.25 で脈動)。
  if (stars > 0) {
    ctx.save();
    ctx.globalAlpha = stars;
    // オレンジのハロー (頭の周りの楕円リング)。
    ctx.strokeStyle = "#ff7a00";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(cx, f.y - 8, 30, 9, 0, 0, Math.PI * 2);
    ctx.stroke();
    // 星2個 (頭上で回る)。
    ctx.fillStyle = "#ffd60a";
    for (let i = 0; i < 2; i++) {
      const a = t * 6 + i * Math.PI;
      const sx = cx + Math.cos(a) * 30;
      const sy = f.y - 6 + Math.sin(a) * 8;
      drawStar(ctx, sx, sy, 7, 3, 5);
    }
    ctx.restore();
  }
  // 急降下中の星の軌跡。
  drawFastFallStars(ctx, f, t);
  // プレイヤーマーカー (本家式: 頭上の小さな上向き三角▲。プレイヤー色で識別する。
  // 名前も楕円リングも本家にはないので描かない)。
  // V-2911-NEW190: 画面KO中は残りのファイターのインジケーターを消す
  // (本家 SSB4「Screen KO」: 画面KOされたキャラが実際にKOされるまで消える。
  // hideMarker が真のとき三角も％表示も描かない。カメラのランダム移動は未実装)。
  const triY = f.y - 14 + Math.sin(t * 3 + f.id * 2) * 2;
  if (!hideMarker) {
    ctx.save();
    ctx.fillStyle = playerColor;
    ctx.strokeStyle = "rgba(0,0,0,0.6)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, triY - 9);
    ctx.lineTo(cx + 9, triY + 6);
    ctx.lineTo(cx - 9, triY + 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  // V-H28: 高%のとき頭上マーカーの位置へ現在のダメージ%を表示する (本家は
  // Brawl 以降、頭上マーカーの位置に%が時々出る。Brawl では概ね高%のときだけ)。
  // Ultimate の閾値・頻度・表示時間は未確認のため、100% 以上で常時表示とする。
  // 体力制では残り HP を表示する (f.hp > 0 が体力制の目印。% 制では hp = 0)。
  // V-2911-NEW190: 画面KO中は％表示もインジケーターの一部として消す。
  if (!hideMarker && f.damage >= 100) {
    const staminaMode = (f.hp ?? 0) > 0;
    const pctLabel = staminaMode ? `HP ${Math.max(0, Math.round(f.hp ?? 0))}` : `${f.damage.toFixed(0)}%`;
    ctx.save();
    ctx.font = "bold 13px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(0,0,0,0.7)";
    ctx.strokeText(pctLabel, cx, triY - 20);
    ctx.fillStyle = damageColor(f.damage);
    ctx.fillText(pctLabel, cx, triY - 20);
    ctx.restore();
  }
  // V-2106-6: DI の青い streak (本家: ふっとび方向に青い筋が出る)。
  // ふっとび中 (hitstun > 0・空中) で速度が速いとき、速度の逆向きに青い筋を引く。
  if (f.hitstun > 0 && !f.grounded && (Math.abs(f.vx) > 300 || Math.abs(f.vy) > 300)) {
    const sp = Math.hypot(f.vx, f.vy);
    const nx = f.vx / sp;
    const ny = f.vy / sp;
    const len = Math.min(90, sp * 0.12);
    const fade = Math.min(1, f.hitstun / 0.3);
    ctx.save();
    ctx.globalAlpha = 0.7 * fade;
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx - nx * len, cy - ny * len);
    ctx.stroke();
    ctx.restore();
  }
  // V-2106-6: SDI の白いスパイクアーク (本家: 入力方向に白いトゲ状の弧が出る)。
  // sdiDir は 8 方向 (0=右, 1=右上, 2=上, 3=左上, 4=左, 5=左下, 6=下, 7=右下)。
  // sdiTick >= 2 の入力だけを 0.35 秒表示する (ヒットストップ中の入力を拾う)。
  const prevSdi = sdiFlashById.get(f.id);
  if (f.sdiDir >= 0 && f.sdiTick >= 2 && (!prevSdi || prevSdi.dir !== f.sdiDir || t - prevSdi.at > 0.35)) {
    sdiFlashById.set(f.id, { dir: f.sdiDir, at: t });
  }
  const sdiFlash = sdiFlashById.get(f.id);
  if (sdiFlash && t - sdiFlash.at < 0.35) {
    const baseAng = -(sdiFlash.dir * Math.PI) / 4; // 8方向を画面座標 (y 下向き) へ変換
    const sdiA = 1 - (t - sdiFlash.at) / 0.35;
    ctx.save();
    ctx.globalAlpha = 0.9 * sdiA;
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 3;
    const r0 = f.h * 0.55;
    const r1 = f.h * 0.85;
    for (let k = -2; k <= 2; k++) {
      const a = baseAng + (k * Math.PI) / 12;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(cx, cy, r1, baseAng - Math.PI / 6, baseAng + Math.PI / 6);
    ctx.stroke();
    ctx.restore();
  }
  // V-2106-7: 空中回避の白いフラッシュ (本家: 回避中は体が白くチラつく)。
  if (f.dodge?.kind === "air" && Math.floor(t * 14) % 2 === 0) {
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.ellipse(cx, cy, f.w * 0.62, f.h * 0.52, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // V-2911-NEW194: チーム戦のチーム色アウトライン (本家 SmashWiki「Team Battle」:
  // スマブラ4・Ultimate ではチーム帰属を体の色付きアウトラインで示す。HUD の
  // チームバッジ・味方半透明トグルはそのまま。team >= 0 がチーム戦の目印。
  // フレームアート側の対応は不要で、描画の輪郭線のみで再現する)。
  if (f.team >= 0) {
    const teamColor = TEAM_OUTLINE_COLORS[f.team] ?? "#ffffff";
    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = teamColor;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(cx, cy, f.w * 0.62, f.h * 0.55, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

// V-0906-NEW1: 星型KO中も片翼・アルセーヌ・レイジが見える (本家 SmashWiki「Star KO」:
// KO中もキャラの状態が見える)。drawFighter と星型KOの描画で共用する。
// 体の後ろに描くもの (片翼・アルセーヌ)。drawCharacter の前に呼ぶ。
function drawFighterConditionBack(ctx: Ctx, f: MatchState["fighters"][number], cx: number, cy: number, t: number): void {
  // V-0906-1: セフィロスの片翼・ジョーカーのアルセーヌを体の後ろに描く
  // (本家は試合中も常に見える。旧: HUD の文字だけ)。ベクターの近似描画で、
  // トレース画ではない。影の直後・体の前に描く。
  if (f.winged) {
    // 片翼 (背中側＝向いている方向と反対に出る。ゆっくり羽ばたく)。
    const flap = Math.sin(t * 2) * 0.12;
    const bx = cx - f.facing * f.w * 0.15;
    const by = cy - f.h * 0.15;
    const wl = f.w * 1.15;
    const wh = f.h * 0.95;
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(-f.facing * (0.25 + flap));
    ctx.fillStyle = "rgba(24,10,40,0.95)";
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(-f.facing * wl * 0.35, -wh * 0.55, -f.facing * wl * 0.8, -wh * 0.9, -f.facing * wl, -wh * 0.75);
    ctx.bezierCurveTo(-f.facing * wl * 0.72, -wh * 0.5, -f.facing * wl * 0.55, -wh * 0.28, -f.facing * wl * 0.3, -wh * 0.05);
    ctx.bezierCurveTo(-f.facing * wl * 0.18, wh * 0.12, -f.facing * wl * 0.08, wh * 0.08, 0, 0);
    ctx.closePath();
    ctx.fill();
    // 羽の筋 (濃い紫の線)。
    ctx.strokeStyle = "rgba(88,28,135,0.8)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-f.facing * wl * 0.1, -wh * 0.08);
    ctx.quadraticCurveTo(-f.facing * wl * 0.5, -wh * 0.45, -f.facing * wl * 0.85, -wh * 0.68);
    ctx.stroke();
    ctx.restore();
  }
  if (f.arsene) {
    // アルセーヌ (ジョーカーの背後に大きく立つ黒赤の影。ゆっくり上下する)。
    const bob = Math.sin(t * 1.5) * 4;
    const aw = f.w * 1.6;
    const ah = f.h * 1.5;
    ctx.save();
    ctx.globalAlpha = 0.85;
    ctx.translate(cx, cy - ah * 0.1 + bob);
    // 両翼。
    ctx.fillStyle = "rgba(20,6,10,0.95)";
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(0, -ah * 0.1);
      ctx.bezierCurveTo(s * aw * 0.5, -ah * 0.7, s * aw * 0.95, -ah * 0.95, s * aw, -ah * 0.8);
      ctx.bezierCurveTo(s * aw * 0.7, -ah * 0.45, s * aw * 0.45, -ah * 0.15, s * aw * 0.2, ah * 0.05);
      ctx.closePath();
      ctx.fill();
    }
    // 体 (黒赤の影)。
    const ag = ctx.createLinearGradient(0, -ah * 0.6, 0, ah * 0.5);
    ag.addColorStop(0, "rgba(127,29,29,0.95)");
    ag.addColorStop(1, "rgba(10,4,6,0.95)");
    ctx.fillStyle = ag;
    ctx.beginPath();
    ctx.ellipse(0, -ah * 0.05, f.w * 0.42, ah * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
    // 目 (赤く光る 2 点)。
    ctx.fillStyle = "rgba(239,68,68,0.95)";
    ctx.beginPath();
    ctx.arc(-f.w * 0.13, -ah * 0.28, 3, 0, Math.PI * 2);
    ctx.arc(f.w * 0.13, -ah * 0.28, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // FS-NEW4: 切りふだ待機中のオーラ (本家: 待機中はキャラが多色のオーラに包まれる)。
  // 体の後ろに色相が回る放射グラデーション＋脈打つ輪を描く (新規アセットなし)。
  if (f.fsStandby) {
    const auraR = f.h * 0.95;
    const hue = (t * 120) % 360;
    ctx.save();
    const ag = ctx.createRadialGradient(cx, cy, auraR * 0.1, cx, cy, auraR);
    ag.addColorStop(0, `hsla(${hue}, 100%, 65%, 0.55)`);
    ag.addColorStop(0.6, `hsla(${(hue + 120) % 360}, 100%, 60%, 0.28)`);
    ag.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = ag;
    ctx.beginPath();
    ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.5 + 0.2 * Math.sin(t * 8);
    ctx.strokeStyle = `hsl(${(hue + 240) % 360}, 100%, 70%)`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, auraR * 0.82 + Math.sin(t * 8) * 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

// 体の前に描くもの (カズヤのレイジ・クランプル電撃・全キャラ共通のレイジ湯気)。
// drawCharacter の後に呼ぶ。facing は描画向き (振り向き途中の向き)、crouching はしゃがみ中か。
function drawFighterConditionFront(ctx: Ctx, f: MatchState["fighters"][number], cx: number, cy: number, t: number, facing: 1 | -1, crouching: boolean): void {
  // カズヤの怒り (レイジ): 100% 以上で赤いオーラ (本家も赤いオーラ) + 白いきらめき。
  // 金色・火花は出さない。レイジドライブ中は既存の必殺ポーズを使う。
  if (f.charId === "kazuya" && isRaging(f)) {
    ctx.save();
    ctx.globalAlpha = 0.16 + 0.06 * Math.sin(t * 6);
    ctx.fillStyle = "#ff2a2a";
    ctx.beginPath();
    ctx.ellipse(cx, cy, f.w * 1.05, f.h * 0.9, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = 0.3 + 0.15 * Math.sin(t * 12);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, f.h * 0.72 + Math.sin(t * 12) * 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    // レイジの目 (本家: レイジ中は目が赤く光る)。ベクター・フレーム絵のどちらでも
    // 見えるよう、drawCharacter の後でオーバーレイとして描く。目の位置は
    // drawCharacter と同じ局所座標 (頭 (0,-24)、目 (-4,-26)/(5,-26)) を
    // 画面座標に換算したもの (u = f.h/66)。しゃがみ中は頭が下がるため少し下げる。
    const eu = f.h / 66;
    const eyeY = cy - 26 * eu + (crouching ? f.h * 0.12 : 0);
    for (const ex of [cx + facing * -4 * eu, cx + facing * 5 * eu]) {
      ctx.save();
      ctx.globalAlpha = 0.45 + 0.2 * Math.sin(t * 10);
      ctx.fillStyle = "#ff3030";
      ctx.beginPath();
      ctx.arc(ex, eyeY, 5.5 * eu, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.fillStyle = "#ff2020";
      ctx.beginPath();
      ctx.arc(ex, eyeY, 3 * eu, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // FS-NEW4: 切りふだ待機中の目 (本家: 待機中は目が明るい黄色に光る。メタナイトのみ赤だが
  // xcord にメタナイトはいないため全キャラ黄色)。ベクター・フレーム絵のどちらでも見えるよう
  // レイジの目と同じ位置にオーバーレイとして描く。
  if (f.fsStandby) {
    const feu = f.h / 66;
    const feyeY = cy - 26 * feu + (crouching ? f.h * 0.12 : 0);
    for (const ex of [cx + facing * -4 * feu, cx + facing * 5 * feu]) {
      ctx.save();
      ctx.globalAlpha = 0.6 + 0.25 * Math.sin(t * 10);
      ctx.fillStyle = "#ffe600";
      ctx.beginPath();
      ctx.arc(ex, feyeY, 6 * feu, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.fillStyle = "#fff7ae";
      ctx.beginPath();
      ctx.arc(ex, feyeY, 3 * feu, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // クランプル中の電撃 (魔神拳の Fist-Down 効果): 体を包む稲妻。3 本のギザギザ稲妻が点滅する。
  if (f.crumple > 0 && f.stocks > 0 && f.respawn <= 0) {
    const cu = f.h / 66;
    for (let i = 0; i < 3; i++) {
      if (Math.sin(t * 22 + i * 2.1) <= 0) continue;
      const bx = cx + (i - 1) * f.w * 0.32;
      const by = cy - f.h * 0.2 + (i % 2) * f.h * 0.22;
      ctx.save();
      ctx.globalAlpha = 0.85;
      ctx.strokeStyle = "#7fd4ff";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(bx, by - 14 * cu);
      ctx.lineTo(bx + 5 * cu, by - 5 * cu);
      ctx.lineTo(bx - 4 * cu, by + 2 * cu);
      ctx.lineTo(bx + 5 * cu, by + 9 * cu);
      ctx.lineTo(bx, by + 15 * cu);
      ctx.stroke();
      ctx.restore();
    }
  }

  // レイジの視覚表現 [V-R1]: 100% から体が赤く点滅し湯気を出す。150% で最大。
  // カズヤのレイジドライブ (上のブロック) とは別で、全キャラ共通。
  // V-2911-NEW216 (訂正): 100% からの赤点滅＋湯気は全キャラ共通で本家通り
  // (SmashWiki「Rage」頁: 100% で赤く光り steam を発する)。カズヤ限定なのは
  // engulfing red aura＋名前の赤光 (「Rage (Kazuya)」頁 L8-9・L13-14)。旧引用の
  // 「Rage」頁 L7-9 はカズヤ頁の記述で根拠にならない。100% 開始・150% で最大を維持する。
  if (f.damage >= 100 && f.stocks > 0 && f.respawn <= 0) {
    const rageP = Math.min(1, (f.damage - 100) / 50); // 100%→0、150%→1
    const pulse = 0.5 + 0.5 * Math.sin(t * (8 + rageP * 6));
    ctx.save();
    ctx.globalAlpha = 0.10 + rageP * 0.12 + pulse * 0.06;
    const rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, f.h * 0.95);
    rg.addColorStop(0, "rgba(255,40,40,0.9)");
    rg.addColorStop(1, "rgba(255,40,40,0)");
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(cx, cy, f.h * 0.95, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    // 湯気: 頭上から立ちのぼる白い煙 (3 つが循環)。
    for (let i = 0; i < 3; i++) {
      const sp = (t * 0.55 + i / 3) % 1;
      const sx = cx + Math.sin(i * 2.4 + t * 2) * 10;
      const sy = cy - f.h * 0.55 - sp * 34;
      ctx.save();
      ctx.globalAlpha = (0.35 + rageP * 0.25) * (1 - sp);
      ctx.fillStyle = "#e8e8e8";
      ctx.beginPath();
      ctx.arc(sx, sy, 4 + sp * 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

}

// V-0906-13: 復活無敵のキラキラ (本家: 無敵中は体がキラキラ光る。見た目の
// 数値記述はないため、体の周りに小さな 4 点星を控えめに散らす。点滅で体が消える
// フレームでもキラキラだけは残るよう、点滅の早期 return より前で呼ぶ)。
function drawInvulnSparkles(ctx: Ctx, f: MatchState["fighters"][number], cx: number, cy: number, t: number): void {
  const rx = Math.max(20, f.w * 0.8);
  const ry = Math.max(24, f.h * 0.7);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.35;
    const tw = 0.5 + 0.5 * Math.sin(t * 9 + i * 1.7);
    const r = 3 + tw * 3.5;
    ctx.save();
    ctx.globalAlpha = 0.25 + tw * 0.55;
    drawStarShape(ctx, cx + Math.cos(a) * rx, cy + Math.sin(a) * ry, r, i % 2 === 0 ? "#ffffff" : "#dbeafe");
    ctx.restore();
  }
}

function drawFighter(
  ctx: CanvasRenderingContext2D,
  f: MatchState["fighters"][number],
  color: string,
  t: number,
  other?: MatchState["fighters"][number] | null,
  platforms?: StagePlatform[],
  filter?: string,
  isFirst = false,
  shocked = false,
  stageId?: string,
  hideMarker = false,
) {
  if (f.stocks <= 0) return;
  // 王冠・マントの描画情報 (drawCharacter へ渡す)。マントの揺れは速度・空中・
  // 被弾から決める (走る・跳ぶ・ふっとぶとなびく)。王冠は頭にある間だけ描く。
  // V-2201-NEW4: フレーム絵は毎フレーム決める (ジャンプ追跡の副作用のため常に呼ぶ)。
  // フィニッシュズーム中は驚いた顔のベクター体を出すため絵を使わない。
  const frameImgForDraw = fighterFrameFor(f);
  const charExtra = {
    crown: f.crown === "head",
    parryGlow: f.parryFlash > 0,
    // 1F フレーム絵 (138): 攻撃中のコマ絵 (なければ null → 1枚レンダー)。
    frameImg: shocked ? null : frameImgForDraw,
    shocked,
    // フレーム絵のポーズ (2D・3D のポーズ別高さ係数用。fighterFrameFor と
    // 同じ分岐でフォルダ名を返す)。
    framePose: fighterFramePoseFor(f) ?? undefined,
    // 色味・CGラウンド: キャラ別補正＋ステージ別リフトをパレットの前に合成する。
    colorFilter: gradeFilterCached(f.charId, stageId ?? "battlefield", filter, stageId === "village" ? villageTimeBandCached() : null),
    capeSway: Math.min(9, Math.abs(f.vx) / 55) + (f.grounded ? 0 : 3.5) + (f.hitstun > 0 || f.tumble ? 6 : 0) + (f.attack ? 1.5 : 0),
    heldCrown: f.heldCrownOf != null,
    heldBomb: f.heldBombOf != null,
    // V-2706-NEW37: ヨッシーのロールはタマゴ、サムスのロールはモーフボール
    // (SmashWiki「Roll」L18-21)。rollBall はロールのボールを地面に置く目印。
    egg: f.swallowed?.egg === true || (f.charId === "yoshi" && f.dodge?.kind === "roll"),
    morphBall: f.charId === "samus" && (f.samusBallT > 0 || f.dodge?.kind === "roll"),
    rollBall: f.charId === "samus" && f.dodge?.kind === "roll",
    // K-36: 誰かを飲み込んでいるときは体が膨らみ、吸い込み中は口を大きく開ける。
    swallowing: f.charId === "kirby" && f.swallowing != null,
    inhaling: f.charId === "kirby" && f.attack?.kind === "neutralB",
  };
  if (f.respawn > 0) {
    // KO 演出中 (V-KO3): キャラは描かない。本家では KO されたキャラはスター／
    // 画面 KO で画面外へ飛んでおり、スポーン位置にはいない。旧仕様はスポーン
    // 位置に待機中のキャラを薄く描いており、星とキャラが二重に見えていた。
    // 星／画面 KO の絵は drawKoKindOverlay が描く。
    return;
  }
  // つかみ運び (DK カーゴ): 背負われた側は DK の肩に横たえて描く (専用パス)。
  const cargoGrabber = cargoGrabberOf(f, other);
  if (cargoGrabber) {
    drawCargoVictim(ctx, f, cargoGrabber, t, color);
    return;
  }
  // コマンド投げの運び (フライングスラム / ダークダイブ / ヘブンズドア):
  // 掴まれた側は投げ手の頭上に持ち上げて描く (専用パス)。
  const cmdGrabber = commandGrabberOf(f, other);
  if (cmdGrabber) {
    drawCommandGrabVictim(ctx, f, cmdGrabber, t, color);
    return;
  }
  // 無敵の点滅 (本家: 無敵中はキャラが点滅する。旧は半透明 (alpha 0.2–0.7) に
  // して背景が透けて見え、ステージの暗い部分で色が変わったように見えた。
  // 点滅は不透明のまま描画を間引く (背景は透けない)。つかみ・投げ中の無敵は
  // 本家で点滅しないため対象外)。
  // V-0906-13: 復活無敵のキラキラ (点滅で体が消えるフレームでも残す)。
  if (f.invuln > 0 && f.grabbing == null && !f.throwAnim) drawInvulnSparkles(ctx, f, f.x + f.w / 2, f.y + f.h / 2, t);
  if (f.invuln > 0 && f.grabbing == null && !f.throwAnim && Math.floor(t * 10) % 2 === 1) return;
  ctx.save();
  const cx = f.x + f.w / 2;
  // V-2409-NEW1: 崖上がり中は体を崖下から足場上面へ徐々に持ち上げる。
  // つかみ時は f.y = 足場上面 - 2、上がり後は f.y = 足場上面 - f.h のため、
  // 中心の差は f.h - 2 px。登り始め (climbP = 0) は崖下の位置、終わりは地上の位置。
  // 影 (drawFighterShadow) は f のまま足場上に残す。
  let cy = f.y + f.h / 2;
  const climbPForY = ledgeClimbProgress(f);
  if (climbPForY >= 0) cy += (1 - climbPForY) * (f.h - 2);
  else {
    // V-2417-NEW2: 崖ロール・崖攻撃の登り中も体を崖下から足場上面へ徐々に持ち上げる (通常上がりと同じ量)。
    const riseForY = ledgeRiseProgress(f);
    if (riseForY != null) cy += (1 - riseForY.p) * (f.h - 2);
  }

  // ヒットストップの揺れ (桜井動画 B-2: 受ける側を大きく・与える側を小さく揺らす。
  // エンジンが f.hitShake に入れる (被弾側 ~1.0、攻撃側 ~0.35)。影や地面の土には付けず、体だけ揺らす)。
  const hitShx = f.hitShake > 0 ? Math.sin(t * 90) * f.hitShake * 6 : 0;
  const hitShy = f.hitShake > 0 ? Math.cos(t * 90) * f.hitShake * 3 : 0;
  // シールドの泡の基準サイズ (体の描画は f.h そのもの。判定は f.w/f.h のまま)。
  const dw = f.w * 1.25;
  const dh = f.h * 1.25;
  // 埋まっている (DK ヘッドバット): 地面に沈める量と、もがきの横揺れ
  const buried = f.buried > 0;
  const burySink = buried ? f.h * 0.72 : 0;
  const buryWiggle = buried ? Math.sin(t * 25) * 2.5 : 0;
  // 色味・CGラウンド: 地面の影αはステージの明るさに連動させる。
  const shadowAlpha = fighterGroundShadowAlpha(stageId ?? "battlefield", stageId === "village" ? villageTimeBandCached() : null);
  drawFighterShadow(ctx, f, platforms, shadowAlpha);

  drawFighterConditionBack(ctx, f, cx, cy, t);
  // 受け身のフラッシュ (がけ・壁・天井受け身が決まった瞬間の 0.4 秒)。
  // 本家式: 白い閃光だけ。金色の火花は本家にないので出さない。
  // §38 T-5: 体の後ろ (drawCharacter の前) に描く。体の上に重ねると
  // 前転・後転・その場の体の向きが 12F 隠れて読めなくなるため。
  if (f.techFlash > 0) {
    const tp = f.techFlash / 0.4;
    ctx.save();
    ctx.globalAlpha = tp * 0.85;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, f.h * 0.9);
    g.addColorStop(0, "rgba(255,255,255,0.95)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, f.h * 0.9, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // 投げの振り抜きポーズ (releaseThrow の直後 0.35 秒。方向別)。
  const tf = throwFlashById.get(f.id);
  const throwPose: "up" | "down" | "fwd" | "back" | null = tf && t - tf.at < 0.35 ? tf.dir : null;
  // 投げの振り (P1): 投げモーション中 (解放前) は throwAnim の方向・経過Fで
  // キーフレーム補間する。旧: 投げ中は idle のままだった (解放後のフラッシュのみ)。
  // 投げキーフレームは投げ開始からのFで記録されているので、interpThrowPose には
  // (経過F − 解放F) を渡す (内部で解放Fを足して投げ開始からのFになる)。
  const ta = f.throwAnim;
  const throwAnimDir: "up" | "down" | "fwd" | "back" | null = ta
    ? ta.dir === "f" ? "fwd" : ta.dir === "b" ? "back" : ta.dir === "u" ? "up" : "down"
    : null;
  const throwDir = throwPose ?? throwAnimDir;
  // しゃがみ: 下を押して地上に静止しているとき (エンジンにしゃがみ状態はない)。
  const crouching = f.grounded && f.prevDown && f.hitstun <= 0 && !f.attack && !f.dodge && !f.shielding && Math.abs(f.vx) < 30;
  const pose: FighterPose =
    throwDir ? "attack"
    : f.shieldBreak > 0 ? "dizzy"
    : f.ledge ? "ledge"
    : f.tauntT > 0 ? "taunt"
    : f.attack ? "attack"
    : f.shielding ? "shield"
    : crouching ? "crouch"
    : "idle";
  // 動き: エンジンの状態からその瞬間のポーズを決める (FighterGame と同一ロジック)。
  const anim = computeFighterAnim(f, t);
  // タンブル回転 (360°スピン): 蓄積した回転角で往復の揺れを置き換える。
  const spin = tumbleSpinAngle(f, t);
  if (spin !== 0) anim.tumble = spin;
  // 投げの振り・振り抜き: 方向別に腕・体のポーズを上書きする。
  // 1Fキーフレーム補間 (§34): 投げ中は投げ開始からの経過F、解放後は
  // 解放F + 経過F で補間する (P1: 投げ中も補間。旧: 投げ中は idle)。
  // 運搬への移行 (ta.transition) にはキーフレームが無いので持ち上げる簡易ポーズ。
  // データが無い投げは従来の簡易ポーズのまま。
  if (throwDir) {
    if (ta && ta.transition) {
      anim.armUp = 0.8; anim.crouch = 0.4; anim.lean = -0.1;
    } else {
      const dirKey = throwDir === "up" ? "u" : throwDir === "down" ? "d" : throwDir === "fwd" ? "f" : "b";
      const releaseF = THROW_RELEASE_F[f.charId]?.[dirKey] ?? 0;
      const kfFrame = throwPose && tf ? (t - tf.at) * 60 : ta ? ta.t * 60 - releaseF : 0;
      const kfThrow = interpThrowPose(f.charId, throwDir, kfFrame);
      if (kfThrow) applyAnimPose(anim, kfThrow, 1);
      else if (throwDir === "fwd") { anim.armReach = 1; anim.lean = 0.18; }
      else if (throwDir === "back") { anim.armBackReach = 1; anim.lean = -0.15; }
      else if (throwDir === "up") { anim.armUp = 1; anim.armReach = 0.3; }
      else { anim.crouch = 0.7; anim.armReach = 0.8; anim.armUp = -0.5; }
    }
  }
  // フットストゥール: 踏んだ側は小ジャンプの跳ね返りポーズ (既存の上昇ポーズと同じ値)。
  // 踏まれた側は少し潰れて頭を下げる (本家で踏まれると固まる/落下するのを見せるだけ)。
  const stoolT = footstoolTime(f);
  const stoolVictim = isFootstooled(f, other);
  if (stoolT > 0) {
    anim.scaleY = 1.06; anim.scaleX = 0.96;
    anim.legFwdLift = 7; anim.legBackLift = 5;
    anim.legFwdX = 3; anim.legBackX = -3;
    anim.armUp = 0.3; anim.bobY = 0;
  } else if (stoolVictim) {
    anim.scaleY = 0.9; anim.scaleX = 1.07;
    anim.crouch = Math.max(anim.crouch, 0.6);
    anim.lean = 0.08;
  }
  // トロッコ乗車中 (スティーブ): 座った姿勢で描く (足を前に出し、体を少し後ろに倒す)。
  // 位置はエンジンがトロッコに合わせる。描画はポーズだけ変える。
  if (f.charId === "steve" && (f as unknown as { steveRiding?: boolean }).steveRiding) {
    anim.crouch = Math.max(anim.crouch, 0.7);
    anim.lean = -0.12;
    anim.legFwdX = 10;
    anim.legFwdLift = 8;
    anim.legBackX = -4;
    anim.legBackLift = 4;
    anim.armReach = 0.7;
    anim.armUp = -0.5;
    anim.bobY = 3;
  }
  // 振り向きモーション: 向きが反転したら 8F (0.13 秒) かけて体をひねって回る。
  // 本家は瞬時に反転しない。前半は元の向きのまま横に潰れ、真横で向きが切り替わり、
  // 後半は新しい向きで戻る。描画のみ (判定・入力には影響しない)。
  const prevFacing = prevFacingById.get(f.id);
  let drawFacing: 1 | -1 = f.facing;
  let turnSquash = 1;
  if (prevFacing !== undefined && prevFacing !== f.facing && f.respawn <= 0) {
    const turn = turnAnimById.get(f.id);
    if (!turn || turn.from !== prevFacing) turnAnimById.set(f.id, { at: t, from: prevFacing });
  }
  const turnRec = turnAnimById.get(f.id);
  if (turnRec) {
    const tp = (t - turnRec.at) / 0.13;
    if (tp >= 1 || tp < 0) {
      turnAnimById.delete(f.id);
    } else {
      turnSquash = 0.15 + 0.85 * Math.abs(2 * tp - 1);
      drawFacing = tp < 0.5 ? turnRec.from : f.facing;
      anim.lean += Math.sin(tp * Math.PI) * 0.12;
    }
  }
  prevFacingById.set(f.id, f.facing);
  anim.scaleX *= turnSquash;
  // 上Bスピン (DK スピニングコング / クッパ 回転シェル): 判定中だけ体ごと回転させる。
  // 振り始めは 0、判定が終わると 0.25 秒かけて元の向きに戻る。
  let spinAngle = 0;
  if (f.attack && f.attack.kind === "upB" && (f.charId === "donkeyKong" || f.charId === "bowser")) {
    const sd = attackDefOf(f, "upB");
    const spinT = Math.min(Math.max(f.attack.t - sd.startup, 0), sd.active);
    const recT = Math.max(0, f.attack.t - sd.startup - sd.active);
    spinAngle = spinT * 16 * Math.max(0, 1 - recT / 0.25);
  } else if (f.attack && f.attack.kind === "nair" && f.charId === "bowser") {
    // クッパホイール (空中での側転): 振りの間に体ごと 1 回転する。
    const sd = attackDefOf(f, "nair");
    const spinT = Math.min(Math.max(f.attack.t - sd.startup, 0), sd.active);
    const recT = Math.max(0, f.attack.t - sd.startup - sd.active);
    spinAngle = (spinT / Math.max(0.001, sd.active)) * Math.PI * 2 * Math.max(0, 1 - recT / 0.25);
  }
  // ドロップシャドウを付ける。体の大きさは f.h そのもの (本家実測: Link 立ち姿
  // 130px / 1.40 = 93px = f.h、Chrom 205px / 2.33 = 88px = f.h。旧 1.25 倍は
  // レンダー・トレース絵とも余白がないため 25% 大きく、足が 0.125×h 沈んでいた)。
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.65)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 5;
  // V-2911-NEW218: パリィ成功時の共通ポーズ身ぶり (本家は固有ポーズだがキャラ別
  // フレームがないため、parryFlash の 0.4 秒間だけ足元を軸に上体をわずかに反らす
  // 共通の姿勢変化で近似。フラッシュの色 (白か)・継続時間・画面暗転は未確認のため、
  // 色は現行の黄色系を維持し、時間は parryFlash 0.4 秒に合わせる)。
  if (f.parryFlash > 0) {
    const parryP = f.parryFlash / 0.4;
    ctx.translate(cx + hitShx, cy + hitShy + f.h / 2);
    ctx.rotate(-drawFacing * 0.05 * parryP);
    ctx.translate(-(cx + hitShx), -(cy + hitShy + f.h / 2));
  }
  if (buried) {
    // 埋まっている: 地面のライン (足元) より下を切り取り、頭と肩と腕だけ見せる。
    ctx.save();
    ctx.beginPath();
    ctx.rect(-10000, -10000, 20000, (f.y + f.h) + 10000);
    ctx.clip();
    drawCharacter(ctx, f.charId, cx + buryWiggle + hitShx, cy + burySink + hitShy, f.h, drawFacing, t, pose, anim, charExtra);
    ctx.restore();
  } else {
    if (spinAngle !== 0) {
      ctx.save();
      ctx.translate(cx + hitShx, cy + hitShy);
      ctx.rotate(spinAngle);
      ctx.translate(-(cx + hitShx), -(cy + hitShy));
    }
    drawCharacter(ctx, f.charId, cx + hitShx, cy + hitShy, f.h, drawFacing, t, pose, anim, charExtra);
    if (spinAngle !== 0) ctx.restore();
  }
  ctx.restore();
  // 腹アーマーのヒビ (KR-1。SmashWiki「Belly Super Armor」: ヒビは 11.5HP で
  // 小さく、6.1HP で大きくなる。ベクター描画・フレーム絵のどちらでも腹板の
  // 位置 (drawCharacter の腹板と同じ局所座標 (3,12)) に重ねて描く。埋まって
  // いるときは腹が地面の下のため描かない)。
  if (f.charId === "krool" && !buried && f.bellyHp <= 11.5) {
    const bellyBig = f.bellyHp <= 6.1;
    const bu = f.h / 66;
    ctx.save();
    ctx.translate(cx + drawFacing * 3 * bu + hitShx, cy + 12 * bu + hitShy);
    ctx.scale(drawFacing * bu, bu);
    ctx.strokeStyle = bellyBig ? "rgba(120,72,20,0.9)" : "rgba(120,72,20,0.55)";
    ctx.lineWidth = bellyBig ? 2 : 1.5;
    ctx.beginPath();
    ctx.moveTo(-7, -10);
    ctx.lineTo(-1, -3);
    ctx.lineTo(-6, 4);
    ctx.moveTo(5, -8);
    ctx.lineTo(1, 0);
    ctx.lineTo(7, 7);
    ctx.stroke();
    if (bellyBig) {
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-11, -2);
      ctx.lineTo(-4, 2);
      ctx.lineTo(-10, 9);
      ctx.moveTo(9, -2);
      ctx.lineTo(4, 5);
      ctx.stroke();
    }
    ctx.restore();
  }
  // スティーブの金床 (C-A6): 空下の発生以降、金床に乗って落下する。鉄なしの
  // 失敗モーション (attack.fail) では金床は出ない。金床は体の下に描く。
  if (f.charId === "steve" && f.attack && f.attack.kind === "dair" && !f.attack.fail) {
    const def = attackDefOf(f, "dair");
    if (f.attack.t >= def.startup) {
      const ax = cx + hitShx;
      const ay = f.y + f.h + hitShy;
      ctx.save();
      ctx.fillStyle = "#3f3f46";
      rr(ctx, ax - 23, ay - 2, 46, 12, 3);
      ctx.fillStyle = "#52525b";
      rr(ctx, ax - 18, ay + 10, 36, 8, 2);
      ctx.fillStyle = "#71717a";
      ctx.fillRect(ax - 23, ay - 2, 46, 3);
      ctx.restore();
    }
  }
  // サムスのグラップルビーム (C-A3): テザー中は手から崖へビームを描く。
  // 崖側の端はワールド座標のまま (ヒットストップの揺れは体だけ)。
  if (f.charId === "samus" && f.tether) {
    const hx = cx + hitShx + drawFacing * 22;
    const hy = cy + hitShy - 8;
    ctx.save();
    ctx.strokeStyle = "#d4d4d8";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.lineTo(f.tether.tx, f.tether.ty);
    ctx.stroke();
    ctx.fillStyle = "#a1a1aa";
    ctx.beginPath();
    ctx.arc(f.tether.tx, f.tether.ty, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // スティーブの武器 (攻撃中の手に持たせる。レンダー表示でも見えるよう drawCharacter の外側で描く)。
  // エリトラの滑空 (upB の後も滑空が続く間は翼を出し続ける)。
  if (f.charId === "steve") {
    drawSteveWeapon(ctx, f, anim, cx + hitShx, cy + hitShy, drawFacing, t);
    const elytraT = (f as unknown as { steveElytraT?: number }).steveElytraT ?? 0;
    if (elytraT > 0 && !(f.attack && f.attack.kind === "upB")) {
      drawSteveElytraWings(ctx, cx + hitShx, cy + hitShy, drawFacing, f.vx, f.vy, t, f.h / 66);
    }
  }
  // 攻撃ポーズのオーバーレイ: レンダー表示のときだけ腕・足・武器を描く
  // (ベクター表示では腕・足・剣が drawCharacter 内で描かれるため不要)。
  // スティーブの武器は drawSteveWeapon が別系統で担当する。
  drawAttackOverlay(ctx, f, anim, cx + hitShx, cy + hitShy, drawFacing, t);
  // 状態別オーバーレイ: 攻撃以外の状態でも手・足を見せる (FEEL_COMPLAINTS §2)。
  drawStateOverlay(ctx, f, anim, cx + hitShx, cy + hitShy, drawFacing, t);
  // 埋まった土の盛り上がり (地面のラインに茶色の土)
  if (buried) {
    ctx.save();
    ctx.fillStyle = "#7a5230";
    ctx.beginPath();
    ctx.ellipse(cx + buryWiggle, f.y + f.h - 2, f.w * 0.72, 10, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#5c3a1a";
    for (let i = 0; i < 3; i++) {
      const ox = (i - 1) * f.w * 0.35;
      ctx.beginPath();
      ctx.ellipse(cx + buryWiggle + ox, f.y + f.h - 6, 5, 3.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }


  // スーパーアーマー中: 体の周りに白い輪郭を出す (アーマーが有効な合図)。
  // アーマーで受けたヒットは白い閃光だけで、ふっとばしの揺れはエンジン側で抑える。
  if (armorActive(f)) {
    ctx.save();
    ctx.globalAlpha = 0.5 + 0.2 * Math.sin(t * 10);
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#ffffff";
    ctx.beginPath();
    ctx.ellipse(cx + hitShx, cy + hitShy, f.w * 0.85, f.h * 0.78, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 被弾フラッシュ (白い閃光だけ。ダメージが大きいほど大きく・濃くする)。
  if (f.flashing > 0) {
    const lastHit = hitFlashById.get(f.id);
    const hitAge = lastHit ? t - lastHit.at : 99;
    const flashScale = lastHit && hitAge < 0.3 ? 0.8 + Math.min(0.8, lastHit.damage * 0.03) : 1;
    const flashAlpha = lastHit && hitAge < 0.3 ? Math.min(0.8, 0.3 + lastHit.damage * 0.02) : 0.45;
    ctx.save();
    ctx.globalAlpha = flashAlpha;
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.ellipse(cx + hitShx, cy + hitShy, f.w * 0.75 * flashScale, f.h * 0.69 * flashScale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 電撃ヒット (EWGF・龍の昇り蹴り・魔神拳): 青白い稲妻を出す。
  // 白フラッシュ＋青い稲妻のみ (金色・火花は出さない)。被弾フラッシュ (0.1 秒) の間だけ。
  if (f.flashing > 0 && f.lastHitElectric) {
    const bp = f.flashing / 0.1;
    const bx = cx + hitShx + drawFacing * 8;
    const by = cy + hitShy - f.h * 0.35;
    ctx.save();
    ctx.globalAlpha = 0.95 * bp;
    ctx.strokeStyle = "#7fd4ff";
    ctx.shadowColor = "#3aa0ff";
    ctx.shadowBlur = 12;
    ctx.lineWidth = 4;
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(bx - 6, by - 26);
    ctx.lineTo(bx + 8, by - 8);
    ctx.lineTo(bx - 2, by - 2);
    ctx.lineTo(bx + 12, by + 18);
    ctx.stroke();
    ctx.restore();
  }

  // つかみ空振りの風切り (白い弧。空振りの最初の 0.15 秒だけ、手の前に出る)。
  if (f.grabWhiff > 0.35) {
    const wp = (0.5 - f.grabWhiff) / 0.15;
    ctx.save();
    ctx.globalAlpha = 0.5 * (1 - wp);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx + drawFacing * 55, cy - 10, 18 + wp * 22, -0.9, 0.9);
    ctx.stroke();
    ctx.restore();
  }

  // パリィの衝撃波リング (黄色い輪が広がる。エンジンの parryFlash が 0.4 秒)。
  // 白フラッシュは廃止 (V-P1): 画面の暗転は render() が、目の黄色発光は
  // drawCharacter (extra.parryGlow) が担当する。
  if (f.parryFlash > 0) {
    const pp = 1 - f.parryFlash / 0.4;
    ctx.save();
    ctx.globalAlpha = (1 - pp) * 0.95;
    ctx.strokeStyle = "#ffd60a";
    ctx.lineWidth = 6 * (1 - pp) + 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 26 + pp * 110, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // DI インジケータ (GAME_FEEL §4: DI が効いた瞬間、最終ふっとばし角度に沿って青い光の筋を描く)。
  if (f.diFlashT > 0) {
    const dp = f.diFlashT / 0.3;
    const ddx = Math.cos(f.diAngle);
    const ddy = -Math.sin(f.diAngle);
    ctx.save();
    ctx.globalAlpha = dp * 0.9;
    ctx.strokeStyle = "#4db2ff";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(cx + hitShx, cy + hitShy);
    ctx.lineTo(cx + hitShx + ddx * f.w * 1.3, cy + hitShy + ddy * f.w * 1.3);
    ctx.stroke();
    ctx.restore();
  }

  // つかみの黄色点滅は描かない (V-B4: 本家にない独自表示のため削除。つかみ残り・
  // 無敵はポーズと時間で読む)。

  // フットストゥールの接触フラッシュ (白い閃光だけ、踏んだ瞬間の 0.15 秒。
  // 被弾フラッシュと同じ楕円を再利用。金色・火花は出さない)。
  // V-2911-NEW183: ファントム・フットスツール (踏まれた側が技中) のときだけ
  // 黄色いジャンプサークルも出す (本家 SSBU 頁)。通常の足場では出ない。
  // 描画側の判定: 踏んだ瞬間にエンジンの phantomFootstool フラグが立って
  // いればファントムとして記録する (3〜4人対戦でも描画側の other 依存がないため判定漏れがない)。
  if (stoolT > 0) {
    if (!footstoolFlashById.has(f.id)) {
      footstoolFlashById.set(f.id, { at: t });
      if ((f as unknown as { phantomFootstool?: boolean }).phantomFootstool) phantomFootstoolById.set(f.id, { at: t });
    }
  } else {
    footstoolFlashById.delete(f.id);
    phantomFootstoolById.delete(f.id);
  }
  const stoolFlash = footstoolFlashById.get(f.id);
  if (stoolFlash && t - stoolFlash.at < 0.15) {
    ctx.save();
    ctx.globalAlpha = 0.45 * (1 - (t - stoolFlash.at) / 0.15);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.ellipse(cx + hitShx, cy + hitShy, f.w * 0.75, f.h * 0.69, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // V-2911-NEW183: ファントム時の黄色いジャンプサークル (0.3 秒。控えめに
  // 体の周りへ少し広がりながら消える。大きさ・表示時間・位置は本家と未確認)。
  const phantomStool = phantomFootstoolById.get(f.id);
  if (phantomStool && t - phantomStool.at < 0.3) {
    const pp = (t - phantomStool.at) / 0.3;
    ctx.save();
    ctx.globalAlpha = 0.85 * (1 - pp);
    ctx.strokeStyle = "#ffd60a";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx + hitShx, cy + hitShy, f.h * 0.55 + pp * 16, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // ため中のオーラ (本家式: ため中は体が白く点滅する。金色の輪や火花は本家にないので出さない)。
  // サムスのチャージショットもため対象 (V-C5): ため中は白く点滅し、アームキャノンが光る。
  const charge = f.smashCharge ? Math.min(1, f.smashCharge.t) : f.punchCharging ? f.punchCharge : f.samusCharging ? f.samusCharge : 0;
  const charging = !!f.smashCharge || f.punchCharging || f.samusCharging;
  if (charging) {
    ctx.save();
    // 最大ためは白く点滅 (本家のフルチャージの合図と同じ)。
    ctx.globalAlpha = charge >= 1 ? 0.45 + 0.35 * Math.sin(t * 12) : 0.35 + charge * 0.45;
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 3 + charge * 3;
    ctx.beginPath();
    ctx.arc(cx, cy, f.h * 0.68 + charge * 14 + Math.sin(t * 20) * 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // サムスのアームキャノンの光 (V-C5): ため量で光る球。フルチャージは強く光る。
  if (f.charId === "samus" && f.samusCharging) {
    const cu = f.h / 66;
    const cannonX = cx + drawFacing * (14 + anim.armReach * 16) * cu;
    const cannonY = cy + (-4 - anim.armUp * 10) * cu;
    ctx.save();
    ctx.globalAlpha = charge >= 1 ? 0.95 : 0.45 + charge * 0.4;
    ctx.shadowColor = "#7ee7ff";
    ctx.shadowBlur = 14 + charge * 14;
    ctx.fillStyle = charge >= 1 ? "#ffffff" : "#aee9ff";
    ctx.beginPath();
    ctx.arc(cannonX, cannonY, 7 + charge * 9 + Math.sin(t * 16) * 1.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // DK ジャイアントパンチのため (V-DK-NB): ため量で右拳が白く光って大きくなる。
  // 本家はためるほど腕が光る (フルチャージは強く光る)。位置は構え絵 F19 の
  // 右拳 (顔の横) に合わせる。スマッシュのため (体全体の白い輪) とは別物で、
  // 両方が出ても混同しない (スマッシュは輪、NB は拳の光)。
  if (f.charId === "donkeyKong" && f.punchCharging) {
    const cu = f.h / 66;
    const fistX = cx + drawFacing * 11 * cu;
    const fistY = cy - 4 * cu;
    ctx.save();
    ctx.globalAlpha = charge >= 1 ? 0.95 : 0.5 + charge * 0.35;
    ctx.shadowColor = "#ffffff";
    ctx.shadowBlur = 10 + charge * 16;
    ctx.fillStyle = charge >= 1 ? "#ffffff" : "#fff7cc";
    ctx.beginPath();
    ctx.arc(fistX, fistY, 6 + charge * 10 + Math.sin(t * 16) * 1.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }


  // 攻撃の判定の可視化は描かない (V-B6: 本家の通常プレイにないデバッグ的表示のため削除。
  // 攻撃ポーズ自体は drawAttackOverlay / drawStateOverlay が描く)。

  // 多段ヒット技: 判定中に白い弧の軌跡を重ねて「多段」だと読めるようにする
  // (白のみ。ヒット数自体はエンジンの hits が決める)。
  if (f.attack && isMultiHitAttack(f)) {
    const mdef = attackDefOf(f, f.attack.kind);
    const mActive = f.attack.t >= mdef.startup && f.attack.t <= mdef.startup + mdef.active;
    if (mActive) {
      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.strokeStyle = "#ffffff";
      for (let i = 0; i < 2; i++) {
        const a0 = t * 18 + i * Math.PI;
        ctx.lineWidth = 3 - i;
        ctx.beginPath();
        ctx.arc(cx + hitShx, cy + hitShy, 30 + i * 12, a0, a0 + Math.PI * 1.1);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // 上必殺ワザの固有エフェクト (キャラごとに見た目を分ける。白い軌跡・白い閃光のみ。
  // 金色・火花・花火は出さない。ガノンの暗いオーラだけ例外として暗色を使う)。
  if (f.attack && f.attack.kind === "upB") {
    const upT = f.attack.t;
    const upDef = attackDefOf(f, "upB");
    const upActive = upT >= upDef.startup && upT <= upDef.startup + upDef.active;
    const upProg = Math.min(1, upT / (upDef.startup + upDef.active + upDef.recovery));
    if (!upActive) {
      // ため中・後隙はエフェクトなし (ためオーラは別ブロックで出る)。
      // V-E25: スティーブのエリトラはロケット花火の点火で始まる (本家 Minecraft:
      // エリトラ＋花火ロケット)。ため (上昇開始前) の間、背中の後ろに点火の
      // 閃光・火花・煙を出す。
      if (f.charId === "steve" && upT < upDef.startup) {
        const ip = upDef.startup > 0 ? Math.min(1, upT / upDef.startup) : 1;
        const bx = cx - drawFacing * 22;
        const by = cy + f.h * 0.25;
        ctx.save();
        ctx.globalAlpha = 0.9 * (1 - ip * 0.4);
        // 点火の閃光 (黄白の放射)。
        const ig = ctx.createRadialGradient(bx, by, 0, bx, by, 34);
        ig.addColorStop(0, "rgba(255,250,200,0.95)");
        ig.addColorStop(0.5, "rgba(255,170,40,0.7)");
        ig.addColorStop(1, "rgba(255,120,0,0)");
        ctx.fillStyle = ig;
        ctx.beginPath();
        ctx.arc(bx, by, 34, 0, Math.PI * 2);
        ctx.fill();
        // 散る火花 (オレンジの筋)。
        ctx.strokeStyle = "#ffb020";
        ctx.lineWidth = 2.5;
        for (let i = 0; i < 5; i++) {
          const a = -Math.PI / 2 + (i - 2) * 0.5 + Math.sin(t * 20 + i) * 0.1;
          const l1 = 10 + ip * 14, l2 = 26 + ip * 22;
          ctx.beginPath();
          ctx.moveTo(bx + Math.cos(a) * l1, by + Math.sin(a) * l1);
          ctx.lineTo(bx + Math.cos(a) * l2, by + Math.sin(a) * l2);
          ctx.stroke();
        }
        // 煙 (灰色の丸が後ろへ流れる)。
        ctx.globalAlpha = 0.35 * (1 - ip * 0.5);
        ctx.fillStyle = "#9aa0a6";
        for (let i = 0; i < 3; i++) {
          ctx.beginPath();
          ctx.arc(bx - drawFacing * (10 + i * 12), by + 6 + i * 4, 6 + i * 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      } else if (f.charId === "fox" && upT < upDef.startup) {
        // F-VIS-2: ファイアフォックスのため炎。ため 43F の間、フォックスの
        // 周囲に炎の粒子を出す (本家はため炎に当たり判定がある)。炎の輪は
        // ため炎の判定半径 (upDef.radius) を示す。移動中の炎は別ブロック。
        const fp = upDef.startup > 0 ? Math.min(1, upT / upDef.startup) : 1;
        ctx.save();
        // ため炎のオーラ (オレンジの柔らかい光)。
        const chargeGlow = ctx.createRadialGradient(cx, cy, 0, cx, cy, f.h * 0.85);
        chargeGlow.addColorStop(0, "rgba(255,140,0,0.30)");
        chargeGlow.addColorStop(1, "rgba(255,140,0,0)");
        ctx.fillStyle = chargeGlow;
        ctx.beginPath();
        ctx.arc(cx, cy, f.h * 0.85, 0, Math.PI * 2);
        ctx.fill();
        // 判定半径の輪 (ためが進むほど濃く)。
        ctx.globalAlpha = 0.18 + fp * 0.25;
        ctx.strokeStyle = "#ff8c00";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, cy, upDef.radius, 0, Math.PI * 2);
        ctx.stroke();
        // 炎の粒子 8 個 (体の周囲をゆっくり回り、ためが進むほど大きくなる)。
        for (let i = 0; i < 8; i++) {
          const flameA = (i / 8) * Math.PI * 2 + t * 2.2;
          const flameR = f.h * 0.52 + Math.sin(t * 25 + i * 2.1) * 4;
          const flameX = cx + Math.cos(flameA) * flameR;
          const flameY = cy + Math.sin(flameA) * flameR * 0.9;
          const flameFlick = (0.6 + fp * 0.4) * (0.85 + 0.15 * Math.sin(t * 31 + i * 1.3));
          const flameRad = 11 * flameFlick;
          ctx.save();
          ctx.globalAlpha = 0.85;
          ctx.fillStyle = "#ff6a00";
          ctx.beginPath();
          ctx.ellipse(flameX, flameY, flameRad * 1.4, flameRad * 0.85, flameA, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#ffb300";
          ctx.beginPath();
          ctx.ellipse(flameX, flameY, flameRad, flameRad * 0.6, flameA, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#fff7cc";
          ctx.beginPath();
          ctx.ellipse(flameX, flameY, flameRad * 0.5, flameRad * 0.3, flameA, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        ctx.restore();
      }
    } else if (f.charId === "mario") {
      // スーパージャンプパンチ: 下に白い上昇の筋、上に拳の白いリング
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.65)";
      ctx.lineWidth = 3;
      for (let i = 0; i < 3; i++) {
        const ox = (i - 1) * 16;
        ctx.beginPath();
        ctx.moveTo(cx + ox, cy + f.h * 0.5);
        ctx.lineTo(cx + ox, cy + f.h * 0.5 + 26);
        ctx.stroke();
      }
      ctx.globalAlpha = 0.5 + 0.3 * Math.sin(t * 18);
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, cy - f.h * 0.62, 12, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    } else if (f.charId === "link") {
      // スピンアタック: 回る青い剣の弧 (2重。BotW の明るい青。V-C21)
      ctx.save();
      ctx.strokeStyle = "rgba(77,178,255,0.85)";
      for (let i = 0; i < 2; i++) {
        const a0 = t * 20 + i * Math.PI;
        ctx.lineWidth = 4 - i;
        ctx.beginPath();
        ctx.arc(cx, cy, 34 + i * 10, a0, a0 + Math.PI * 1.2);
        ctx.stroke();
      }
      ctx.restore();
    } else if (f.charId === "pikachu") {
      // 高速移動: 残像 (速度の逆向きに薄く2体) + 素早い移動の線
      ctx.save();
      ctx.globalAlpha = 0.22;
      drawCharacter(ctx, f.charId, cx - f.vx * 0.03, cy - f.vy * 0.03, f.h, f.facing, t, pose, anim, charExtra);
      ctx.globalAlpha = 0.12;
      drawCharacter(ctx, f.charId, cx - f.vx * 0.06, cy - f.vy * 0.06, f.h, f.facing, t, pose, anim, charExtra);
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.6)";
      ctx.lineWidth = 2;
      const sp = Math.hypot(f.vx, f.vy) || 1;
      const dx = f.vx / sp, dy = f.vy / sp;
      for (let i = 0; i < 3; i++) {
        const ox = (i - 1) * 14;
        ctx.beginPath();
        ctx.moveTo(cx - dx * 30 + ox, cy - dy * 30);
        ctx.lineTo(cx - dx * 55 + ox, cy - dy * 55);
        ctx.stroke();
      }
      // V-1706-22: 電気の泡 (本家: 電光石火の軌跡には白〜青の電気の泡が出る)。
      // 移動方向の後ろに 5 個、速度に沿って並べる。白い芯＋青い縁。
      for (let i = 0; i < 5; i++) {
        const bx = cx - dx * (24 + i * 12) + (bgHash(i, 31) - 0.5) * 22;
        const by = cy - dy * (24 + i * 12) + (bgHash(i, 37) - 0.5) * 22;
        const br = 4 + bgHash(i, 41) * 5;
        const bub = ctx.createRadialGradient(bx - br * 0.3, by - br * 0.3, 0, bx, by, br);
        bub.addColorStop(0, "rgba(255,255,255,0.95)");
        bub.addColorStop(0.6, "rgba(165,216,255,0.75)");
        bub.addColorStop(1, "rgba(77,178,255,0.25)");
        ctx.fillStyle = bub;
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.fill();
      }
      // P-14: 電光石火の赤い矢印 (本家 SmashWiki「Quick Attack」: 移動前に
      // 進む方向を示す赤い矢印が出る)。zip 方向 (zipDir) が決まっていれば
      // それを、なければ速度方向、静止時は上向きを示す。発生前の入力方向は
      // エンジンから見えないため、入力方向と違う向きを示す場合がある
      // (正確な発生前方向には入力の配管が必要。未対応)。
      {
        const zd = f.attack?.zipDir;
        let ax = 0, ay = -1;
        if (zd && (zd.x !== 0 || zd.y !== 0)) {
          const zl = Math.hypot(zd.x, zd.y);
          ax = zd.x / zl; ay = zd.y / zl;
        } else if (sp > 50) {
          ax = dx; ay = dy;
        }
        const pulse = 1 + Math.sin(t * 10) * 0.08;
        const aLen = 55 * pulse;
        const aX0 = cx + ax * 20;
        const aY0 = cy + ay * 20;
        const aX1 = cx + ax * (20 + aLen);
        const aY1 = cy + ay * (20 + aLen);
        ctx.save();
        ctx.strokeStyle = "#b91c1c";
        ctx.fillStyle = "#ff2a2a";
        ctx.lineWidth = 6;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(aX0, aY0);
        ctx.lineTo(aX1, aY1);
        ctx.stroke();
        const ha = Math.atan2(ay, ax);
        ctx.beginPath();
        ctx.moveTo(aX1 + Math.cos(ha) * 12, aY1 + Math.sin(ha) * 12);
        ctx.lineTo(aX1 + Math.cos(ha + 2.6) * 14, aY1 + Math.sin(ha + 2.6) * 14);
        ctx.lineTo(aX1 + Math.cos(ha - 2.6) * 14, aY1 + Math.sin(ha - 2.6) * 14);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    } else if (f.charId === "kirby") {
      // ファイナルカッター (K-34): 頭上に淡青〜白の斬撃の三日月 + 下に白い衝撃波の線。
      // 刀身は銀のシミター (本家: カッターの刃)。
      ctx.save();
      ctx.strokeStyle = "rgba(165,216,255,0.85)";
      ctx.lineWidth = 5;
      const sa = -Math.PI * 0.15 - upProg * Math.PI * 0.7;
      ctx.beginPath();
      ctx.arc(cx, cy - f.h * 0.55, 34, sa, sa + Math.PI * 0.9);
      ctx.stroke();
      ctx.strokeStyle = "rgba(255,255,255,0.9)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, cy - f.h * 0.55, 28, sa, sa + Math.PI * 0.9);
      ctx.stroke();
      // V-1706-24: 地上波は三日月形 (本家: ファイナルカッターの地上波は三日月形の
      // 衝撃波。旧は直線だった)。外円から内円をくり抜いた三日月 (evenodd)。
      ctx.fillStyle = "rgba(190,225,255,0.9)";
      ctx.beginPath();
      ctx.arc(cx + f.facing * 8, cy + f.h * 0.55 - 6, 26, 0, Math.PI * 2);
      ctx.arc(cx - f.facing * 6, cy + f.h * 0.55 - 14, 21, 0, Math.PI * 2);
      ctx.fill("evenodd");
      ctx.strokeStyle = "rgba(255,255,255,0.7)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx + f.facing * 8, cy + f.h * 0.55 - 6, 26, -Math.PI * 0.15, Math.PI * 0.55);
      ctx.stroke();
      ctx.restore();
      // 刀身: 手から斬撃の角度へ伸びる銀のシミター (SWORD_ARCS.upB.kirby)。
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(drawFacing, 1);
      const ku = f.h / 66;
      const kHandX = (14 + anim.armReach * 16) * ku;
      const kHandY = (-4 - anim.armUp * 10) * ku;
      const bladeAng = swordAngleFor(SWORD_ARCS.upB.kirby, "upB", upT, upDef.startup, upDef.active, upDef.recovery);
      const bladeLen = 30 * ku;
      const bx = kHandX + Math.cos(bladeAng) * bladeLen;
      const by = kHandY + Math.sin(bladeAng) * bladeLen;
      const ctrlX = kHandX + Math.cos(bladeAng) * bladeLen * 0.5 - Math.sin(bladeAng) * 4 * ku;
      const ctrlY = kHandY + Math.sin(bladeAng) * bladeLen * 0.5 + Math.cos(bladeAng) * 4 * ku;
      ctx.lineCap = "round";
      ctx.strokeStyle = "#c8d0dc";
      ctx.lineWidth = 5 * ku;
      ctx.beginPath();
      ctx.moveTo(kHandX, kHandY);
      ctx.quadraticCurveTo(ctrlX, ctrlY, bx, by);
      ctx.stroke();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2 * ku;
      ctx.beginPath();
      ctx.moveTo(kHandX, kHandY);
      ctx.quadraticCurveTo(ctrlX, ctrlY, bx, by);
      ctx.stroke();
      ctx.restore();
    } else if (f.charId === "donkeyKong") {
      // スピニングコング: 回る白い渦 (2重の弧)。体自体も回転する (spinAngle)。
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.7)";
      for (let i = 0; i < 2; i++) {
        const a0 = t * 22 + i * Math.PI;
        ctx.lineWidth = 4 - i;
        ctx.beginPath();
        ctx.arc(cx, cy, 30 + i * 10, a0, a0 + Math.PI * 1.1);
        ctx.stroke();
      }
      ctx.restore();
    } else if (f.charId === "fox") {
      // ファイアフォックス: 速度の逆向きに炎の軌跡 (本家はオレンジ〜黄の炎。
      // 白い円の列だけだった旧表示を、炎色のティアドロップ＋白い芯に変える)。
      // V-0906-8: ファイアフォックス発射バースト (本家: 発射の瞬間に青白い
      // バースト。Fire Fox ページに色・形状の記述はないため、GIF 相当の青白い
      // 発光として描く)。発射直後 (startup から約 11F) だけ出す。
      const burstT = upT - upDef.startup;
      if (burstT >= 0 && burstT < 0.18) {
        const burstP = burstT / 0.18;
        const bsp = Math.hypot(f.vx, f.vy) || 1;
        const bdx = f.vx / bsp, bdy = f.vy / bsp;
        const bang = Math.atan2(bdy, bdx);
        ctx.save();
        ctx.globalAlpha = (1 - burstP) * 0.95;
        const burstG = ctx.createRadialGradient(cx, cy, 0, cx, cy, 30 + burstP * 52);
        burstG.addColorStop(0, "rgba(255,255,255,0.95)");
        burstG.addColorStop(0.4, "rgba(147,197,253,0.75)");
        burstG.addColorStop(1, "rgba(59,130,246,0)");
        ctx.fillStyle = burstG;
        ctx.beginPath();
        ctx.arc(cx, cy, 30 + burstP * 52, 0, Math.PI * 2);
        ctx.fill();
        // 発射方向への青白い筋 (6 本)。
        ctx.strokeStyle = "#dbeafe";
        ctx.lineWidth = 3;
        for (let bi = 0; bi < 6; bi++) {
          const a = bang + (bi - 2.5) * 0.35;
          const r0 = 14 + burstP * 20, r1 = 44 + burstP * 46;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
          ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
          ctx.stroke();
        }
        // 広がる青白いリング。
        ctx.strokeStyle = "rgba(219,234,254,0.9)";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(cx, cy, 18 + burstP * 48, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      ctx.save();
      const sp = Math.hypot(f.vx, f.vy) || 1;
      const dx = f.vx / sp, dy = f.vy / sp;
      const ang = Math.atan2(dy, dx);
      for (let i = 0; i < 5; i++) {
        const d = 24 + i * 12;
        const px = cx - dx * d, py = cy - dy * d;
        const r = 11 - i * 1.7;
        const flick = 0.85 + 0.15 * Math.sin(t * 31 + i * 1.3);
        ctx.save();
        ctx.globalAlpha = (0.75 - i * 0.12) * flick;
        ctx.translate(px, py);
        ctx.rotate(ang);
        // 外炎 (オレンジ) → 中炎 (黄) → 芯 (白)。
        ctx.fillStyle = "#ff6a00";
        ctx.beginPath();
        ctx.ellipse(0, 0, r * 1.5, r * 0.85, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffb300";
        ctx.beginPath();
        ctx.ellipse(0, 0, r * 1.05, r * 0.6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#fff7cc";
        ctx.beginPath();
        ctx.ellipse(0, 0, r * 0.55, r * 0.32, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    } else if (f.charId === "krool") {
      // プロペラパック: プロペラの下に回る風の渦 (従来通り)。
      // 巻き込んだ相手はエンジンがクルールと一緒に運ぶため、渦だけで運搬が読める。
      ctx.save();
      ctx.globalAlpha = 0.75;
      ctx.strokeStyle = "#e0f7ff";
      ctx.lineWidth = 4;
      for (let i = 0; i < 3; i++) {
        const a0 = t * 22 + (i * Math.PI * 2) / 3;
        ctx.beginPath();
        ctx.arc(cx, cy + f.h * 0.55, 26 + i * 10, a0, a0 + Math.PI * 1.1);
        ctx.stroke();
      }
      ctx.strokeStyle = "rgba(255,255,255,0.6)";
      ctx.lineWidth = 2;
      for (let i = 0; i < 4; i++) {
        const a = t * 30 + i * 1.7;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * 30, cy + f.h * 0.55 + Math.sin(a) * 12);
        ctx.lineTo(cx + Math.cos(a) * 52, cy + f.h * 0.55 + Math.sin(a) * 18);
        ctx.stroke();
      }
      ctx.restore();
    } else if (f.charId === "steve") {
      // エリトラ: 背中に灰色の滑空翼 (本家は灰色。白い膜ではない) + 後ろに白い速度線
      drawSteveElytraWings(ctx, cx, cy, drawFacing, f.vx, f.vy, t, f.h / 66);
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.55)";
      ctx.lineWidth = 2;
      for (let i = 0; i < 3; i++) {
        const oy = (i - 1) * 12;
        ctx.beginPath();
        ctx.moveTo(cx - 26, cy + oy);
        ctx.lineTo(cx - 52, cy + oy);
        ctx.stroke();
      }
      ctx.restore();
    } else if (f.charId === "kazuya") {
      // 天国の扉: 拳の上に白い縦の柱 + 下に白い上昇の筋
      ctx.save();
      const g = ctx.createLinearGradient(cx, cy - f.h * 0.6, cx, cy - f.h * 0.6 - 60);
      g.addColorStop(0, "rgba(255,255,255,0.5)");
      g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = g;
      ctx.fillRect(cx - 7, cy - f.h * 0.6 - 60, 14, 60);
      ctx.strokeStyle = "rgba(255,255,255,0.6)";
      ctx.lineWidth = 3;
      for (let i = 0; i < 2; i++) {
        const ox = (i - 0.5) * 18;
        ctx.beginPath();
        ctx.moveTo(cx + ox, cy + f.h * 0.5);
        ctx.lineTo(cx + ox, cy + f.h * 0.5 + 22);
        ctx.stroke();
      }
      ctx.restore();
    } else if (f.charId === "bowser") {
      // 回転シェル: 甲羅の周りに速く回る白い弧 (3重)。体自体も回転する (spinAngle)。
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.75)";
      for (let i = 0; i < 3; i++) {
        const a0 = t * 26 + i * (Math.PI * 2 / 3);
        ctx.lineWidth = 4 - i;
        ctx.beginPath();
        ctx.arc(cx, cy, 30 + i * 8, a0, a0 + Math.PI * 1.0);
        ctx.stroke();
      }
      ctx.restore();
    } else if (f.charId === "ganondorf") {
      // 魔人拳: 上昇時に暗いオーラ (暗紫の半透明) + 白い縁の弧 + 下に白い筋
      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = "#190a2e";
      ctx.beginPath();
      ctx.ellipse(cx, cy, f.w * 0.95, f.h * 0.85, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.globalAlpha = 0.6;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, cy - f.h * 0.4, 30, Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();
      ctx.strokeStyle = "rgba(255,255,255,0.55)";
      ctx.lineWidth = 2.5;
      for (let i = 0; i < 2; i++) {
        const ox = (i - 0.5) * 18;
        ctx.beginPath();
        ctx.moveTo(cx + ox, cy + f.h * 0.5);
        ctx.lineTo(cx + ox, cy + f.h * 0.5 + 24);
        ctx.stroke();
      }
      ctx.restore();
    }
  }


  // リフレクター (V-C17): フォックスの下B中、青い六角形のエネルギーバリア。
  // 反射した瞬間は reflectFlashById が立ち、白く強く光る。
  if (f.attack && f.attack.kind === "downB" && f.charId === "fox") {
    const rDef = attackDefOf(f, "downB");
    const rActive = f.attack.t >= rDef.startup && f.attack.t <= rDef.startup + rDef.active;
    if (rActive) {
      const rf = reflectFlashById.get(f.id);
      const flash = rf && t - rf.at < 0.25 ? 1 - (t - rf.at) / 0.25 : 0;
      const pulse = 0.75 + 0.25 * Math.sin(t * 10);
      ctx.save();
      ctx.globalAlpha = (0.55 + flash * 0.4) * pulse;
      ctx.strokeStyle = flash > 0 ? "#bfe6ff" : "#35a7ff";
      ctx.lineWidth = 3 + flash * 3;
      ctx.shadowColor = "#35a7ff";
      ctx.shadowBlur = 10 + flash * 14;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
        const hx = cx + Math.cos(a) * 52;
        const hy = cy - f.h * 0.08 + Math.sin(a) * 52;
        if (i === 0) ctx.moveTo(hx, hy); else ctx.lineTo(hx, hy);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.globalAlpha = 0.10 + flash * 0.25;
      ctx.fillStyle = "#35a7ff";
      ctx.fill();
      ctx.restore();
    }
  }

  // ファイアブレスの炎 (V-C14): 口元から前方へ炎の楕円を描く (描画のみ。判定は変えない)。
  if (f.attack && f.attack.kind === "neutralB" && f.charId === "bowser") {
    const bDef = attackDefOf(f, "neutralB");
    const bActive = f.attack.t >= bDef.startup && f.attack.t <= bDef.startup + bDef.active;
    if (bActive) {
      const mouthX = cx + drawFacing * 30;
      const mouthY = cy - f.h * 0.42;
      for (let i = 0; i < 4; i++) {
        const fl = 0.6 + 0.4 * Math.sin(t * 24 + i * 1.7);
        const fx = mouthX + drawFacing * (14 + i * 15);
        const fy = mouthY + Math.sin(t * 18 + i * 2.1) * 3;
        ctx.save();
        ctx.globalAlpha = 0.85 - i * 0.16;
        ctx.fillStyle = i % 2 === 0 ? "#ff9a3d" : "#ffd60a";
        ctx.beginPath();
        ctx.ellipse(fx, fy, (16 - i * 2.5) * fl, (9 - i * 1.5) * fl, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  // ファルコンパンチの炎 (V-C8): ため中は拳を包む炎、振り抜き時はハヤブサ形の炎。
  if (f.attack && f.attack.kind === "neutralB" && f.charId === "falcon") {
    const pDef = attackDefOf(f, "neutralB");
    const pWindup = f.attack.t < pDef.startup;
    const pActive = f.attack.t >= pDef.startup && f.attack.t <= pDef.startup + pDef.active;
    if (pWindup || pActive) {
      const fu = f.h / 66;
      const fistX = cx + drawFacing * (14 + anim.armReach * 16) * fu;
      const fistY = cy + (-4 - anim.armUp * 10) * fu;
      const fl = pWindup ? 0.5 + (f.attack.t / pDef.startup) * 0.5 : 1;
      ctx.save();
      ctx.shadowColor = "#ff7a1a";
      ctx.shadowBlur = 16;
      ctx.globalAlpha = 0.9;
      if (pActive) {
        // 振り抜き: ハヤブサ形の炎 (体・翼・くちばし)。
        ctx.translate(fistX, fistY);
        ctx.scale(drawFacing, 1);
        ctx.fillStyle = "#ff7a1a";
        ctx.beginPath();
        ctx.ellipse(8, 0, 22, 10, -0.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffd60a";
        ctx.beginPath();
        ctx.moveTo(-6, -4);
        ctx.lineTo(-22, -20);
        ctx.lineTo(-2, -12);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(-6, 4);
        ctx.lineTo(-20, 16);
        ctx.lineTo(0, 10);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = "#ff3d00";
        ctx.beginPath();
        ctx.moveTo(28, -2);
        ctx.lineTo(38, 2);
        ctx.lineTo(28, 6);
        ctx.closePath();
        ctx.fill();
      } else {
        // ため中: 拳を包む炎の玉 (ためが進むほど大きく)。
        ctx.fillStyle = "#ff7a1a";
        ctx.beginPath();
        ctx.arc(fistX, fistY, (10 + fl * 8) * (1 + 0.1 * Math.sin(t * 20)), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffd60a";
        ctx.beginPath();
        ctx.arc(fistX, fistY, (6 + fl * 5) * (1 + 0.1 * Math.sin(t * 20 + 1)), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // マリオのケープ (V-C4): 横B中、赤いマントの布を後ろになびかせる
  // (クルール／ガノンの capeGrad 流用)。
  if (f.attack && f.attack.kind === "sideB" && f.charId === "mario") {
    const cDef = attackDefOf(f, "sideB");
    const cProg = Math.min(1, f.attack.t / (cDef.startup + cDef.active + cDef.recovery));
    const sway = Math.sin(t * 14) * 6 + Math.sin(cProg * Math.PI) * 10;
    ctx.save();
    const capeGrad = ctx.createLinearGradient(cx, cy - f.h * 0.5, cx, cy + f.h * 0.3);
    capeGrad.addColorStop(0, "#c0392b");
    capeGrad.addColorStop(1, "#7b241c");
    ctx.fillStyle = capeGrad;
    ctx.beginPath();
    ctx.moveTo(cx - drawFacing * 6, cy - f.h * 0.52);
    ctx.quadraticCurveTo(cx - drawFacing * 34, cy - f.h * 0.35 + sway, cx - drawFacing * 44, cy + f.h * 0.1 + sway);
    ctx.quadraticCurveTo(cx - drawFacing * 30, cy + f.h * 0.28 + sway, cx - drawFacing * 4, cy + f.h * 0.2);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // ---- カービィ専用描画 (K-33 ハンマー / K-35 ストーン / K-36 吸い込み) ----
  if (f.charId === "kirby") {
    const ku = f.h / 66;
    const atk = f.attack;
    const kHandX = (14 + anim.armReach * 16) * ku;
    const kHandY = (-4 - anim.armUp * 10) * ku;

    // K-36: 吸い込みの渦とキラキラ (吸い込みの発生 10F 以降、持続中)。口の前で
    // 渦巻く白い弧と、口へ吸い込まれるピンク・白のキラキラ (本家: 白い渦巻き
    // 線＋小さな星やほこりが口へ吸い込まれる)。位置は t から決まる。
    if (atk?.kind === "neutralB" && atk.t >= 10 / 60) {
      const mouthX = cx + drawFacing * 22 * ku;
      const mouthY = cy - 2 * ku;
      ctx.save();
      for (let i = 0; i < 3; i++) {
        const cyc = (t * 26 + i * 11) % 30;
        const r = Math.max(2, (30 - cyc) * ku);
        const a0 = t * 8 + i * 2.1;
        ctx.strokeStyle = `rgba(255,255,255,${(0.75 - cyc * 0.015).toFixed(2)})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(mouthX, mouthY, r, a0, a0 + Math.PI * 1.2);
        ctx.stroke();
      }
      for (let i = 0; i < 6; i++) {
        const cyc = (t * 40 + i * 7) % 34;
        const r = (34 - cyc) * ku;
        const a = 0.6 + i * 1.05 + t * 2;
        ctx.fillStyle = i % 2 === 0 ? "rgba(255,143,179,0.9)" : "rgba(255,255,255,0.9)";
        drawStar(ctx, mouthX + Math.cos(a) * r, mouthY + Math.sin(a) * r * 0.7, 4 * ku, 1.8 * ku, 4);
      }
      ctx.restore();
    }

    // K-33: ハンマーフリップ。ため中 (hammerCharging) と横Bの振り (attack) の
    // ときハンマーを描く。ため量で炎が付き、フルチャージで振りが上向きになる。
    const hammerCharge = f.hammerCharging ? f.hammerCharge : (atk?.kind === "sideB" ? (atk.charge ?? 0) : 0);
    const hammerActive = f.hammerCharging || atk?.kind === "sideB";
    if (hammerActive) {
      const fullCharge = hammerCharge >= 1;
      let swingAng: number;
      if (atk?.kind === "sideB") {
        // 振りの角度: 未ためは水平の薙ぎ (後ろ -2.4 → 前 0.3)、フルチャージは
        // 上向きの振り (後ろ -2.4 → 上 -1.57)。本家はフルチャージで上向きに振る。
        const hDef = attackDefOf(f, "sideB");
        const hp = Math.min(1, atk.t / Math.max(0.001, (hDef.startup + hDef.active) / 60));
        const endAng = fullCharge ? -1.57 : 0.3;
        swingAng = -2.4 + (endAng + 2.4) * hp;
      } else {
        // ため中はハンマーを構える (少し下げた角度)。
        swingAng = -0.5 + Math.sin(t * 4) * 0.05;
      }
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(drawFacing, 1);
      // 柄 (木の茶色)。手からハンマー頭へ。
      const headX = kHandX + Math.cos(swingAng) * 34 * ku;
      const headY = kHandY + Math.sin(swingAng) * 34 * ku;
      ctx.strokeStyle = "#6b4a2a";
      ctx.lineWidth = 5 * ku;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(kHandX, kHandY);
      ctx.lineTo(headX, headY);
      ctx.stroke();
      // 頭: 銀のハンマーヘッド (長軸が柄と垂直の楕円)。本家ハンマーは銀の金属頭。
      ctx.fillStyle = "#b9c2cc";
      ctx.beginPath();
      ctx.ellipse(headX, headY, 14 * ku, 8 * ku, swingAng + Math.PI / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#dfe6f3";
      ctx.beginPath();
      ctx.ellipse(headX, headY, 9 * ku, 5 * ku, swingAng + Math.PI / 2, 0, Math.PI * 2);
      ctx.fill();
      // ため炎: ため量・攻撃のチャージ量に応じた橙赤の炎 (頭の周り 5 個)。
      // 本家はフルチャージでハンマーが発火する。
      if (hammerCharge > 0) {
        for (let i = 0; i < 5; i++) {
          const fa = (i / 5) * Math.PI * 2 + t * 6;
          const fr = 14 * ku * (0.6 + hammerCharge * 0.6);
          const fx = headX + Math.cos(fa) * fr;
          const fy = headY + Math.sin(fa) * fr;
          const flick = 0.8 + 0.2 * Math.sin(t * 31 + i * 2.4);
          const frad = ku * flick * (0.5 + hammerCharge * 0.5);
          ctx.globalAlpha = 0.85 * hammerCharge;
          ctx.fillStyle = "#ff5a1f";
          circle(ctx, fx, fy, 7 * frad);
          ctx.fillStyle = "#ffb300";
          circle(ctx, fx, fy, 4 * frad);
        }
        ctx.globalAlpha = 1;
      }
      ctx.restore();
      // フルチャージ点滅: ためが満タンのとき、カービィ全体が赤橙に点滅する (本家)。
      if (f.hammerCharging && fullCharge) {
        ctx.save();
        ctx.globalAlpha = 0.18 + 0.12 * Math.sin(t * 16);
        ctx.fillStyle = "#ff5a1f";
        ctx.beginPath();
        ctx.ellipse(cx, cy, f.w * 0.7, f.h * 0.62, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // K-35: ストーン。6 形態のうち 1 つをランダムで描く (本家はランダムで
    // 6 形態、性能は同じ)。形態はストーン開始時に決め、終わるまで同じ。
    // 白桃色の煙が変身直後と解除直前に出る。
    if (atk?.kind === "downB") {
      if (!kirbyStoneFormById.has(f.id)) kirbyStoneFormById.set(f.id, Math.floor(Math.random() * 6));
      const form = kirbyStoneFormById.get(f.id) ?? 0;
      const st = atk.t;
      const sDef = attackDefOf(f, "downB");
      const sTotal = (sDef.startup + sDef.active + sDef.recovery) / 60;
      ctx.save();
      ctx.translate(cx, cy + f.h * 0.1);
      if (form === 0) {
        // (1) ピンクの石
        ctx.fillStyle = "#f783ac";
        ctx.beginPath();
        ctx.ellipse(0, 0, 26 * ku, 22 * ku, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#e64980";
        ctx.beginPath();
        ctx.ellipse(0, 8 * ku, 20 * ku, 10 * ku, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (form === 1) {
        // (2) 棘付き鉄球
        ctx.fillStyle = "#495057";
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * 20 * ku, Math.sin(a) * 20 * ku);
          ctx.lineTo(Math.cos(a + 0.2) * 30 * ku, Math.sin(a + 0.2) * 30 * ku);
          ctx.lineTo(Math.cos(a - 0.2) * 30 * ku, Math.sin(a - 0.2) * 30 * ku);
          ctx.closePath();
          ctx.fill();
        }
        ctx.fillStyle = "#6c757d";
        circle(ctx, 0, 0, 22 * ku);
        ctx.fillStyle = "#adb5bd";
        circle(ctx, -6 * ku, -7 * ku, 7 * ku);
      } else if (form === 2) {
        // (3) 100 トンの重り
        ctx.fillStyle = "#495057";
        rr(ctx, -22 * ku, -14 * ku, 44 * ku, 28 * ku, 4 * ku);
        ctx.fillStyle = "#343a40";
        rr(ctx, -22 * ku, 6 * ku, 44 * ku, 8 * ku, 4 * ku);
        ctx.strokeStyle = "#868e96";
        ctx.lineWidth = 3 * ku;
        ctx.beginPath();
        ctx.arc(0, -20 * ku, 6 * ku, 0, Math.PI * 2);
        ctx.stroke();
      } else if (form === 3) {
        // (4) リップのゴミブロック (ピンクの立方体)
        ctx.fillStyle = "#f783ac";
        rr(ctx, -22 * ku, -20 * ku, 44 * ku, 40 * ku, 3 * ku);
        ctx.strokeStyle = "#e64980";
        ctx.lineWidth = 2 * ku;
        ctx.strokeRect(-22 * ku, -20 * ku, 44 * ku, 40 * ku);
        ctx.strokeStyle = "#c2255c";
        ctx.lineWidth = 2 * ku;
        ctx.beginPath();
        ctx.moveTo(-14 * ku, -8 * ku);
        ctx.lineTo(14 * ku, -8 * ku);
        ctx.moveTo(-14 * ku, 4 * ku);
        ctx.lineTo(14 * ku, 4 * ku);
        ctx.stroke();
      } else if (form === 4) {
        // (5) スラマー (SMB3 のドッスン)。怒った顔の灰色の四角。
        ctx.fillStyle = "#868e96";
        for (let i = 0; i < 4; i++) {
          const sx = (-18 + i * 12) * ku;
          ctx.beginPath();
          ctx.moveTo(sx - 5 * ku, -24 * ku);
          ctx.lineTo(sx, -32 * ku);
          ctx.lineTo(sx + 5 * ku, -24 * ku);
          ctx.closePath();
          ctx.fill();
        }
        rr(ctx, -24 * ku, -24 * ku, 48 * ku, 48 * ku, 4 * ku);
        ctx.fillStyle = "#ffffff";
        circle(ctx, -10 * ku, -6 * ku, 5 * ku);
        circle(ctx, 10 * ku, -6 * ku, 5 * ku);
        ctx.fillStyle = "#212529";
        circle(ctx, -9 * ku, -5 * ku, 2.5 * ku);
        circle(ctx, 9 * ku, -5 * ku, 2.5 * ku);
        ctx.strokeStyle = "#212529";
        ctx.lineWidth = 2.5 * ku;
        ctx.beginPath();
        ctx.moveTo(-16 * ku, -12 * ku);
        ctx.lineTo(-5 * ku, -8 * ku);
        ctx.moveTo(16 * ku, -12 * ku);
        ctx.lineTo(5 * ku, -8 * ku);
        ctx.moveTo(-12 * ku, 10 * ku);
        ctx.lineTo(-4 * ku, 6 * ku);
        ctx.lineTo(4 * ku, 10 * ku);
        ctx.lineTo(12 * ku, 6 * ku);
        ctx.stroke();
      } else {
        // (6) 宝箱 (BotW の古代の祠の宝箱。Ultimate からの形態)
        ctx.fillStyle = "#8d5524";
        rr(ctx, -24 * ku, -14 * ku, 48 * ku, 28 * ku, 4 * ku);
        ctx.fillStyle = "#a86a2e";
        rr(ctx, -24 * ku, -22 * ku, 48 * ku, 12 * ku, 6 * ku);
        ctx.fillStyle = "#ffd60a";
        rr(ctx, -4 * ku, -22 * ku, 8 * ku, 36 * ku, 2 * ku);
        ctx.fillStyle = "#212529";
        circle(ctx, 0, 2 * ku, 3 * ku);
      }
      ctx.restore();
      // 白桃色の煙: 変身直後 0.4 秒 (消えていく) と解除直前 0.3 秒 (膨らむ)。
      const smokeA = st < 0.4 ? 1 - st / 0.4
        : st > sTotal - 0.3 ? Math.sin(((st - (sTotal - 0.3)) / 0.3) * Math.PI) : 0;
      if (smokeA > 0) {
        ctx.save();
        for (let i = 0; i < 5; i++) {
          const px = cx + (i - 2) * 14 * ku;
          const py = cy + f.h * 0.1 - 10 * ku + Math.sin(i * 2) * 6 * ku - st * 8;
          const pr = (10 + i * 2) * ku * (0.6 + smokeA * 0.6);
          ctx.globalAlpha = smokeA * (i % 2 === 0 ? 0.7 : 0.55);
          ctx.fillStyle = i % 2 === 0 ? "#ffffff" : "#ffb6c1";
          circle(ctx, px, py, pr);
        }
        ctx.restore();
      }
    } else {
      kirbyStoneFormById.delete(f.id);
    }
  }

  // F-VIS-1: フォックス・イリュージョンの残像。横Bの突進中 (発生 25F 以降)、
  // 電光石火の残像パターンを流用して速度の逆向きに薄い残像 2 体＋白〜淡青の
  // 速度線 3 本を描く。残像の位置は速度から決まるため突進に合わせて動く。
  // V-0906-7: 本家は白〜淡青の残像で緑はない (GIF で確認)。緑の輝き・速度線を
  // 白〜淡青に変える。
  if (f.attack && f.attack.kind === "sideB" && f.charId === "fox") {
    const sDef = attackDefOf(f, "sideB");
    const sTotal = sDef.startup + sDef.active + sDef.recovery;
    const sSpd = Math.hypot(f.vx, f.vy);
    if (f.attack.t >= sDef.startup && f.attack.t <= sTotal && sSpd > 150) {
      ctx.save();
      ctx.globalAlpha = 0.22;
      drawCharacter(ctx, f.charId, cx - f.vx * 0.03, cy - f.vy * 0.03, f.h, drawFacing, t, pose, anim, charExtra);
      ctx.globalAlpha = 0.12;
      drawCharacter(ctx, f.charId, cx - f.vx * 0.06, cy - f.vy * 0.06, f.h, drawFacing, t, pose, anim, charExtra);
      ctx.restore();
      // 残像の白〜淡青の輝き＋速度線 (V-0906-7: 本家に緑はない)。
      ctx.save();
      const sdx = f.vx / sSpd, sdy = f.vy / sSpd;
      for (let i = 0; i < 2; i++) {
        const ghostX = cx - f.vx * (0.03 + i * 0.03);
        const ghostY = cy - f.vy * (0.03 + i * 0.03);
        const ghostGlow = ctx.createRadialGradient(ghostX, ghostY, 0, ghostX, ghostY, f.h * 0.7);
        ghostGlow.addColorStop(0, i === 0 ? "rgba(180,220,255,0.28)" : "rgba(160,200,255,0.22)");
        ghostGlow.addColorStop(1, "rgba(160,200,255,0)");
        ctx.fillStyle = ghostGlow;
        ctx.beginPath();
        ctx.arc(ghostX, ghostY, f.h * 0.7, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = "rgba(200,225,255,0.65)";
      ctx.lineWidth = 2;
      for (let i = 0; i < 3; i++) {
        const lineOx = (i - 1) * 14;
        ctx.beginPath();
        ctx.moveTo(cx - sdx * 30 + lineOx, cy - sdy * 30);
        ctx.lineTo(cx - sdx * 55 + lineOx, cy - sdy * 55);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // カズヤの怒り (レイジ)
  // レイジの視覚表現 (V-R1)
  drawFighterConditionFront(ctx, f, cx, cy, t, drawFacing, crouching);
  // V-1706-23: かみなりの自己ヒット時の衝撃波 (本家: F34-36 に 15% の衝撃波。
  // エンジンは F34 で thunderShockFired を立てて判定・無敵を出すが、見た目が
  // なかった。桃色がかった白い電気の球＋黄色いアーク＋小さな黄色い火花)。
  if (f.charId === "pikachu" && f.attack?.kind === "downB" && f.attack.thunderShockFired) {
    const sp = Math.min(1, Math.max(0, (f.attack.t - 34 / 60) / 0.5));
    const shR = 34 + sp * 76;
    ctx.save();
    ctx.globalAlpha = Math.max(0, 0.85 * (1 - sp));
    const sg = ctx.createRadialGradient(cx, cy, 0, cx, cy, shR);
    sg.addColorStop(0, "rgba(255,255,255,0.95)");
    sg.addColorStop(0.45, "rgba(255,190,225,0.55)");
    sg.addColorStop(1, "rgba(255,190,225,0)");
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.arc(cx, cy, shR, 0, Math.PI * 2);
    ctx.fill();
    // 黄色いアーク (3 本。回りながら広がる)。
    ctx.strokeStyle = "#ffe066";
    ctx.lineWidth = 3;
    for (let i = 0; i < 3; i++) {
      const a0 = t * 9 + (i * Math.PI * 2) / 3;
      ctx.beginPath();
      ctx.arc(cx, cy, 26 + sp * 62, a0, a0 + Math.PI * 0.7);
      ctx.stroke();
    }
    // 小さな黄色い火花 (6 個。外へ散る)。
    ctx.fillStyle = "#ffe95e";
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + t * 5;
      const sr = 44 + sp * 56;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * sr, cy + Math.sin(a) * sr, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // V-1706-21: シールド・星・マーカー等のオーバーレイは 3D 表示時も 2D で描くため
  // drawFighterOverlays へ分離した (3D では drawFighter 本体を飛ばす)。
  drawFighterOverlays(ctx, f, t, color, anim.stars, isFirst, hideMarker);
  ctx.restore();
}

// V-2911-NEW217: タイマーは 1時間以上のときだけ H:MM:SS.cs、1時間未満は M:SS.cs
// (SmashWiki「Match timer」L12-15 の H:MM:SS.cs 形式＋頁頭画像の目視: 1時間未満は
// 「2:30.00」(時の桁なし)、1時間以上は「1:36:56.96」。本家は1時間未満は時の桁なし)。
// 1時間以上のとき分は2桁ゼロ埋め、秒・センチ秒も2桁を維持。
function formatTime(sec: number) {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const cs = Math.floor((clamped * 100) % 100);
  if (h > 0) return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}.${cs.toString().padStart(2, "0")}`;
  return `${m}:${s.toString().padStart(2, "0")}.${cs.toString().padStart(2, "0")}`;
}

// ---- ステージ選択 (エンジンの STAGES をそのまま読む。増えたら自動で出る) ----

/** 足場の構成から短い説明を作る (例: 広い足場・すり抜け足場3つ / 平ら)。 */
function stageDesc(stage: StageDef, form: StageForm = "normal"): string {
  const oneWay = stage.platforms.filter((p) => p.oneWay).length;
  const main = stage.platforms.find((p) => !p.oneWay);
  const widthLabel = !main ? "足場なし" : main.w >= 950 ? "広い足場" : main.w <= 600 ? "狭い足場" : "標準の足場";
  const platLabel = form === "omega" ? "平ら（Ω化）" : form === "battlefield" ? "すり抜け足場3つ（戦場化）" : oneWay === 0 ? "平ら" : `すり抜け足場${oneWay}つ`;
  return `${widthLabel}・${platLabel}`;
}

/** ステージフォーム (P2-11): 通常 / Ω化 (終点化: 主足場のみ) / 戦場化 (戦場の3足場)。
    本家通り、ブラストゾーン・背景・主足場はステージのまま、足場だけ変わる。
    エンジンは state.platforms (試合のコピー) を読むため、試合作成後に
    applyStageForm で差し替えれば判定・描画とも反映される (エンジン改修不要)。
    動く足場は静止形に置き換える (move なしのため updateMovingPlatforms は素通り)。 */
type StageForm = "normal" | "omega" | "battlefield";
function stageFormPlatforms(stage: StageDef, form: StageForm): StagePlatform[] {
  if (form === "normal") return stage.platforms;
  const main = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
  if (form === "omega") return [{ ...main }];
  const topY = main.y - 250;
  const sideY = main.y - 130;
  return [
    { ...main },
    { x: main.x + 85, y: sideY, w: 230, h: 18, oneWay: true },
    { x: main.x + main.w - 315, y: sideY, w: 230, h: 18, oneWay: true },
    { x: main.x + (main.w - 230) / 2, y: topY, w: 230, h: 18, oneWay: true },
  ];
}
function applyStageForm(m: MatchState, form: StageForm): void {
  if (form === "normal") return;
  m.platforms = stageFormPlatforms(getStageCached(m.stageId), form).map((p) => ({ ...p }));
}

/** ステージのプレビュー。drawStage を流用して背景＋足場をそのまま描く (P1-9)。
    large のときは 440×248 の大きなプレビューになる。 */
function StagePreview({ stageId, large, form }: { stageId: string; large?: boolean; form?: StageForm }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const stage = getStageCached(stageId);
    const W = large ? 440 : 220;
    const H = large ? 248 : 124;
    const dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
    c.width = W * dpr;
    c.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    // drawStage はワールド座標 (1280×720) で描く。アスペクトは 220/124 ≒ 1280/720
    // なので縦横同じ倍率で縮小すればよい。t=0 で静止画にする。
    const s = W / STAGE_W;
    ctx.save();
    ctx.scale(s, s);
    drawStage(ctx, stageId, 0, stageFormPlatforms(stage, form ?? "normal"), undefined, undefined, undefined, undefined, { stageForm: form ?? "normal" });
    ctx.restore();
    // スポーン点 (黄色い点) はワールド座標のまま描く。
    const sx = W / STAGE_W;
    const sy = H / STAGE_H;
    ctx.fillStyle = "#ffd60a";
    for (const sp of stage.spawns) {
      ctx.beginPath();
      ctx.arc(sp.x * sx, (sp.y + 24) * sy, large ? 6 : 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [stageId, large, form]);
  return <canvas ref={ref} className="block w-full h-auto" style={{ aspectRatio: "220 / 124" }} />;
}

// N-HOSTSTAGE: アリーナのステージ種別の表示名 (部屋作成・待機中で共用)。
const STAGE_MODE_LABEL: Record<FighterStageMode, string> = {
  choice: "各自で選ぶ", random: "ランダム", "random-bf": "戦場化ランダム",
  "random-omega": "終点化ランダム", "random-bf-omega": "戦場化・終点化ランダム",
  "in-order": "順番に", "take-turns": "交代で選ぶ",
};

/** ステージ選択の並び順 (P1-8。本家準拠: 戦場→終点→小戦場→すま村→ポケモンスタジアム→オリジナル)。
    エンジンの STAGES 配列自体は変えない。表示順だけここで決める。 */
const STAGE_SELECT_ORDER: string[] = ["battlefield", "final", "smallbattle", "village", "stadium", "harbor", "skyline", "forge", "steps"];

// V-0906-NEW7: ステージ曲の選択 (本家: ステージ選択で曲を選べる)。
// ステージごとの曲を localStorage に保存し、試合開始時にサイト共通プレイヤーへ反映する。
// 「おまかせ」(未選択) のステージは今流れている曲のままにする。
const STAGE_MUSIC_KEY = "xcord-fighter-stage-music";
function getStageMusicMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STAGE_MUSIC_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function getStageMusic(stageId: string): string | null {
  const map = getStageMusicMap();
  const id = map[stageId];
  return typeof id === "string" && ALL_BGM_SONGS.some((s) => s.id === id) ? id : null;
}
function setStageMusic(stageId: string, songId: string | null): void {
  try {
    const map = getStageMusicMap();
    if (songId) map[stageId] = songId;
    else delete map[stageId];
    localStorage.setItem(STAGE_MUSIC_KEY, JSON.stringify(map));
  } catch { /* 保存失敗は無視 */ }
}
function applyStageMusic(stageId: string): void {
  const id = getStageMusic(stageId);
  if (!id) return;
  setIllitBgmSong(id);
  notifyIllitBgmChanged();
}

function StageSelectGrid({ stageId, onSelect, form }: { stageId: string; onSelect: (id: string) => void; form?: StageForm }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {STAGE_SELECT_ORDER.map((id) => getStageCached(id)).map((s) => (
        <button
          key={s.id}
          type="button"
          onClick={() => onSelect(s.id)}
          className={`relative rounded-2xl overflow-hidden text-left ring-2 transition active:scale-[0.98] ${
            stageId === s.id ? "ring-4 ring-yellow-300 scale-[1.03] shadow-[0_0_24px_rgba(255,214,10,0.45)]" : "ring-transparent hover:ring-white/40 hover:scale-[1.02]"
          }`}
        >
          <StagePreview stageId={s.id} form={form} />
          {stageId === s.id && (
            <span className="absolute right-2 top-2 rounded-full bg-yellow-300 px-2 py-0.5 text-xs font-black text-slate-900 shadow">選択中</span>
          )}
          <div className="bg-black/40 px-3 py-2">
            <div className="text-white font-black text-sm leading-tight">{s.name}</div>
            <div className="text-sm text-white/85">{stageDesc(s)}</div>
          </div>
        </button>
      ))}
    </div>
  );
}

/** シリーズシンボル (文字マーク。本家のシリーズアイコンに相当。P1-2)。 */
const SERIES_MARK: Record<string, string> = {
  "マリオ": "M", "ゼルダ": "△", "ポケモン": "●", "カービィ": "★",
  "ドンキーコング": "DK", "スターフォックス": "☆", "マインクラフト": "▦",
  "鉄拳": "拳", "メトロイド": "◎", "F-ZERO": "F", "ヨッシー": "Y",
  "ファイアーエムブレム": "剣",
  "ファイナルファンタジー": "✦",
  "R.O.B.": "R",
  "パンチアウト!!": "KO",
  "ペルソナ": "♠",
};

/** シリーズシンボルのバッジ (丸い台座にマーク1文字)。 */
function SeriesBadge({ series, size = 26 }: { series: string; size?: number }) {
  return (
    <span
      className="inline-flex items-center justify-center rounded-full bg-white/15 font-black text-white ring-1 ring-white/40"
      style={{ width: size, height: size, fontSize: size * 0.52 }}
    >
      {SERIES_MARK[series] ?? "?"}
    </span>
  );
}

/** 本家風の手カーソル (白いグローブの手。P1-7)。画像は使わず SVG で描く。
    塗りだけの図形を重ねてシルエットにし、カフスの色でプレイヤーを示す。 */
// V-0906-9: 手カーソルにポート番号エンブレム (本家: 手カーソルには
// ポート番号が付く)。port があればカフスの右端に番号バッジを描く。
function HandCursor({ color, size = 34, port }: { color: string; size?: number; port?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true"
      style={{ filter: `drop-shadow(0 0 1.5px ${color}) drop-shadow(0 2px 2px rgba(0,0,0,0.6))` }}>
      <g transform="rotate(-28 24 24)" fill="#ffffff">
        <rect x="20" y="3" width="9" height="22" rx="4.5" />
        <rect x="12.5" y="11" width="8" height="15" rx="4" />
        <rect x="29" y="11" width="8" height="15" rx="4" />
        <rect x="11" y="18" width="26" height="17" rx="8" />
        <rect x="6" y="22" width="11" height="8" rx="4" />
        <rect x="11" y="33" width="26" height="9" rx="3" fill={color} />
      </g>
      {port && (
        <>
          <circle cx="38" cy="40" r="9" fill={color} stroke="#ffffff" strokeWidth="1.5" />
          <text x="38" y="40" textAnchor="middle" dominantBaseline="central" fontSize={port.length > 1 ? 7.5 : 11} fontWeight="900" fill="#ffffff">{port}</text>
        </>
      )}
    </svg>
  );
}

/** 選択中キャラの大きな肖像 (P1-6)。全身レンダーを台座つきで描く。 */
function OnlinePortrait({ charId, size = 180, filter, face = false }: { charId: CharacterId; size?: number; filter?: string; face?: boolean }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const [renderTick, setRenderTick] = useState(0);
  useEffect(() => {
    const img = loadFighterRender(charId);
    if (img && img.naturalWidth === 0) {
      const onDone = () => setRenderTick((t) => t + 1);
      img.addEventListener("load", onDone);
      img.addEventListener("error", onDone);
      return () => {
        img.removeEventListener("load", onDone);
        img.removeEventListener("error", onDone);
      };
    }
  }, [charId]);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
    c.width = size * dpr;
    c.height = size * dpr;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, size, size);
    // 顔アップ (DRAWP-T1-9item3): レンダーが読めていれば顔クロップを描く。
    if (face && drawRenderFace(ctx, charId, size)) return;
    const img = getFighterRender(charId);
    if (img) {
      const aspect = img.naturalWidth / img.naturalHeight;
      let dw = size * 0.94;
      let dh = dw / aspect;
      if (dh > size * 0.88) {
        dh = size * 0.88;
        dw = dh * aspect;
      }
      ctx.fillStyle = "rgba(255,255,255,0.16)";
      ctx.beginPath();
      ctx.ellipse(size / 2, size - 3, size * 0.36, size * 0.07, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(255,214,10,0.35)";
      ctx.beginPath();
      ctx.ellipse(size / 2, size - 3, size * 0.36, size * 0.07, 0, 0, Math.PI);
      ctx.fill();
      ctx.drawImage(img, (size - dw) / 2, size - 3 - dh, dw, dh);
      return;
    }
    const ch = getCharacter(charId);
    ctx.fillStyle = `${ch.colors.main}2e`;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2);
    ctx.fill();
    drawCharacter(ctx, charId, size / 2, size / 2 + 5, size * 0.82, 1, 0.4, "idle", IDLE_ANIM);
  }, [charId, size, renderTick]);
  return <canvas ref={ref} style={{ width: size, height: size, filter: filter || undefined }} />;
}

// ---- わざリスト (エンジンのフレームデータを 60fps 換算で表示) ----

const toFrames = (sec: number) => Math.max(1, Math.round(sec * 60));

const NORMAL_MOVES: { label: string; kind: AttackKind }[] = [
  { label: "弱攻撃", kind: "jab" },
  { label: "ダッシュ攻撃", kind: "dash" },
  { label: "横強攻撃", kind: "ftilt" },
  { label: "上強攻撃", kind: "utilt" },
  { label: "下強攻撃", kind: "dtilt" },
  { label: "空中N", kind: "nair" },
  { label: "前空中", kind: "fair" },
  { label: "後空中", kind: "bair" },
  { label: "上空中", kind: "uair" },
  { label: "下空中", kind: "dair" },
];
const SMASH_MOVES: { label: string; kind: AttackKind }[] = [
  { label: "横スマッシュ", kind: "fsmash" },
  { label: "上スマッシュ", kind: "usmash" },
  { label: "下スマッシュ", kind: "dsmash" },
];
const SPECIAL_KEYS = ["neutral", "side", "up", "down"] as const;
const SPECIAL_LABELS: Record<(typeof SPECIAL_KEYS)[number], string> = {
  neutral: "通常必殺",
  side: "横必殺",
  up: "上必殺",
  down: "下必殺",
};

function MoveList({ charId }: { charId: CharacterId }) {
  const ch = getCharacter(charId);
  const row = (label: string, def: { startup: number; active: number; recovery: number; damage: number }) => (
    <tr key={label} className="border-t border-white/10">
      <td className="py-1 pr-2 font-bold text-white/90">{label}</td>
      <td className="py-1 text-center tabular-nums">{Math.round(def.damage)}%</td>
      <td className="py-1 text-center tabular-nums">{toFrames(def.startup)}F</td>
    </tr>
  );
  return (
    <div className="text-sm text-white/90">
      <table className="w-full border-collapse">
        <thead>
          <tr className="text-white/80">
            <th className="py-1 pr-2 text-left">わざ</th>
            <th className="py-1 text-center">威力</th>
            <th className="py-1 text-center">発生</th>
          </tr>
        </thead>
        <tbody>
          {NORMAL_MOVES.map((m) => row(m.label, getMoveDef(charId, m.kind)))}
          {SMASH_MOVES.map((m) => row(`${m.label}（ため可）`, getMoveDef(charId, m.kind)))}
          {SPECIAL_KEYS.map((k) => {
            const s = ch.specials[k];
            return row(`${SPECIAL_LABELS[k]}「${s.name}」`, s);
          })}
        </tbody>
      </table>
      <p className="mt-1 text-xs leading-relaxed text-white/75">発生は60fps換算。投げ：つかみ中に方向＋J／パンメル：J。受け身：倒れた瞬間に方向キー／起き上がり攻撃：倒れた状態でJ。がけ受け身：壁・天井に当たる直前にL。</p>
      {charId === "donkeyKong" && (
        <p className="mt-1 text-xs leading-relaxed text-white/75">DK：K長押しでためパンチ（最大28%）。横Bで埋め、つかみ中は運べる。</p>
      )}
      {charId === "krool" && (
        <p className="mt-1 text-xs leading-relaxed text-white/75">クルール：空後・空下はメテオ。上Bは相手を運んで上昇。</p>
      )}
      {charId === "kazuya" && (
        <p className="mt-1 text-xs leading-relaxed text-white/75">カズヤ：コマンド入力で強化版。100%+でダメージ1.1倍、下Bがレイジドライブ。</p>
      )}
    </div>
  );
}

// ---- 操作ガイド (キーボードの配置をはっきり示す) ----

function KeyCap({ label }: { label: string }) {
  return (
    <span className="inline-block min-w-[22px] rounded-md border border-white/25 bg-white/15 px-1.5 py-1 text-center font-black text-white">
      {label}
    </span>
  );
}

function ControlsLegend({ twoPlayer }: { twoPlayer?: boolean }) {
  const rows: { action: string; keys: string[] }[] = [
    { action: "移動", keys: ["A", "D"] },
    { action: "ジャンプ", keys: ["Space"] },
    { action: "上", keys: ["W"] },
    { action: "下", keys: ["S"] },
    { action: "攻撃", keys: ["J"] },
    { action: "強攻撃", keys: ["方向", "J"] },
    { action: "スマッシュ", keys: ["方向×2", "J"] },
    { action: "必殺", keys: ["K"] },
    { action: "シールド", keys: ["L"] },
    { action: "つかみ", keys: ["U"] },
    { action: "回避（方向→L）", keys: ["L"] },
    { action: "アピール", keys: ["I"] },
  ];
  return (
    <div className="space-y-1">
      {rows.map((r) => (
        <div key={r.action} className="flex items-center gap-2 text-sm">
          <span className="w-32 shrink-0 font-bold text-white/90">{r.action}</span>
          <span className="flex items-center gap-1">
            {r.keys.map((k) => <KeyCap key={k} label={k} />)}
          </span>
        </div>
      ))}
      <p className="text-xs leading-relaxed text-white/75 pt-1">強攻撃：方向＋J（同時押し）。スマッシュ：方向をはじいてから方向＋Jでため、離して発動。空中攻撃：空中で方向＋J（無方向＝空N）。W＋J/Kで上強・上必殺。走行中のはじき＋Jはダッシュ攻撃。</p>
      {twoPlayer && (
        <p className="text-sm text-white/80">2人対戦：1Pは A/D/W/E/S/F/G/R/T（シールドは左Shift）、2Pは矢印キー（シールドはEnter）。</p>
      )}
    </div>
  );
}

/** ランダム選択。現在の選択とは別になるよう、他の中から1つ選ぶ (連打で毎回変わる)。 */
function randomCharId(except?: string): CharacterId {
  const pool = CHARACTER_LIST.filter((c) => c.id !== except);
  return pool[Math.floor(Math.random() * pool.length)].id;
}
function randomStageId(except?: string): string {
  const pool = STAGES.filter((s) => s.id !== except);
  return pool[Math.floor(Math.random() * pool.length)].id;
}

// O-FPS1: 2つのスナップショット間のファイター／飛び道具の座標を線形補間する。
// 位置が大きく跳んだ場合 (復活・撃墜など) は補間せず現在値をそのまま使う。
// ダメージ・ストック・攻撃状態など座標以外は現在値 (curr) のまま。
function lerpOnlineState(prev: MatchState, curr: MatchState, alpha: number): MatchState {
  // DRAWP-T1 (重さ改善 2026-11-27): 旧は毎フレーム new Map + map×2 + spread で
  // 全ファイター・全飛び道具をコピーしていた (実測 ~2.1μs/フレーム)。
  // 第1走査で補間が必要かだけ見て (割当なし)、不要なら curr をそのまま返す。
  // 飛び道具は数件のため線形探索で十分 (Map を作らない)。中身は従来と同一。
  if (alpha >= 1) return curr;
  let need = false;
  for (let i = 0; i < curr.fighters.length; i++) {
    const p = prev.fighters[i];
    const f = curr.fighters[i];
    if (!p) { need = true; break; }
    const dx = f.x - p.x, dy = f.y - p.y;
    if (dx === 0 && dy === 0) continue;
    if (Math.abs(dx) > 300 || Math.abs(dy) > 300) { need = true; break; }
    if (p.x + dx * alpha !== f.x || p.y + dy * alpha !== f.y) { need = true; break; }
  }
  if (!need) {
    for (const pr of curr.projectiles) {
      let pp: MatchState["projectiles"][number] | null = null;
      for (const q of prev.projectiles) { if (q.id === pr.id) { pp = q; break; } }
      if (!pp) continue;
      const dx = pr.x - pp.x, dy = pr.y - pp.y;
      if (dx === 0 && dy === 0) continue;
      if (Math.abs(dx) > 300 || Math.abs(dy) > 300) { need = true; break; }
      if (pp.x + dx * alpha !== pr.x || pp.y + dy * alpha !== pr.y) { need = true; break; }
    }
  }
  if (!need) return curr;
  const lerpPos = (px: number, py: number, cx: number, cy: number): [number, number] => {
    if (Math.abs(cx - px) > 300 || Math.abs(cy - py) > 300) return [cx, cy];
    return [px + (cx - px) * alpha, py + (cy - py) * alpha];
  };
  const fighters = curr.fighters.map((f, i) => {
    const p = prev.fighters[i];
    if (!p) return f;
    const [x, y] = lerpPos(p.x, p.y, f.x, f.y);
    return x === f.x && y === f.y ? f : { ...f, x, y };
  });
  const projectiles = curr.projectiles.map((pr) => {
    let pp: MatchState["projectiles"][number] | null = null;
    for (const q of prev.projectiles) { if (q.id === pr.id) { pp = q; break; } }
    if (!pp) return pr;
    const [x, y] = lerpPos(pp.x, pp.y, pr.x, pr.y);
    return x === pr.x && y === pr.y ? pr : { ...pr, x, y };
  });
  return { ...curr, fighters, projectiles };
}

// キャラ選択グリッド用のレンダーサムネイル。画像が無い (404) 間は色ドットを表示する。
// レンダーは base64 テキスト経由で読むため、Game の PortraitCanvas と同じく
// loadFighterRender + 完了時の再描画 (renderTick) を使う。
// P0-G: load=false (ロビー選択セル) では fetch を開始せず、キャッシュに
// ある読み込み中の画像だけ購読する。選択時の読み込みは selectOnlineChar が行う。
function FighterRenderThumb({ charId, size = 48, face = false, load = true }: { charId: CharacterId; size?: number; face?: boolean; load?: boolean }) {
  const [, setRenderTick] = useState(0);
  const faceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const ch = getCharacter(charId);
  useEffect(() => {
    const img = load ? loadFighterRender(charId) : RENDER_CACHE.get(charId) ?? null;
    // src 未設定の fresh Image は complete === true になるため、
    // !img.complete だけでは fetch 待ちの間にリスナーが付かず
    // 初回はずっとベクター描画のまま固まる。ピクセル未生成なら付ける。
    if (img && img.naturalWidth === 0) {
      const onDone = () => setRenderTick((t) => t + 1);
      img.addEventListener("load", onDone);
      img.addEventListener("error", onDone);
      return () => {
        img.removeEventListener("load", onDone);
        img.removeEventListener("error", onDone);
      };
    }
  }, [charId, load]);
  const ready = load ? getFighterRender(charId) : getCachedFighterRender(charId);
  // 顔アップ (§45): レンダーが読めたら顔クロップを canvas に描く。
  // 読み込み完了時の再描画 (renderTick) でも描き直す。
  useEffect(() => {
    if (!face || !ready) return;
    const c = faceCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
    c.width = size * dpr;
    c.height = size * dpr;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, size, size);
    drawRenderFace(ctx, charId, size);
  });
  if (!ready) {
    // P0-G (fix-check §45C): 未キャッシュの間は色ドット表示のままにする。
    // ベクター肖像への置き換え・ロビー全プリロードは §45C の期待値に抵触するため行わない。
    return <span className="h-4 w-4 shrink-0 rounded-full border border-white/40" style={{ backgroundColor: ch.colors.main }} />;
  }
  if (face) {
    return <canvas ref={faceCanvasRef} className="shrink-0 rounded-lg" style={{ width: size, height: size }} />;
  }
  return (
    <img
      src={ready.src}
      alt={ch.name}
      width={size}
      height={size}
      className="shrink-0 rounded-lg object-contain"
      style={{ width: size, height: size }}
      draggable={false}
    />
  );
}

// P0-B: RTT から品質ドットと色を決める (50ms未満=緑・100ms未満=黄・それ以上=赤)。
function netQuality(rttMs: number): { dots: string; color: string } {
  if (rttMs < 50) return { dots: "●●●●", color: "#4ade80" };
  if (rttMs < 100) return { dots: "●●●○", color: "#facc15" };
  if (rttMs < 200) return { dots: "●●○○", color: "#fb923c" };
  return { dots: "●○○○", color: "#f87171" };
}

/** N-QP-WAITUI / N-BGM: クイックプレイ待機中のミニ表示 (本家 SmashWiki
 * 「Background Matchmaking」: 画面右上のタブに選択ファイターのストック
 * アイコンと進捗バー)。進捗はレート許容差 (allowedDiff 200→600) から計算する。
 * compact=true のときはヘッダー用の小さな表示になる。 */
function QpWaitMini({ qpStatus, charId, compact = false }: { qpStatus: FighterQuickplayStatus; charId: CharacterId; compact?: boolean }) {
  const progress = Math.max(0, Math.min(1, (qpStatus.allowedDiff - 200) / 400));
  return (
    <div className={`flex items-center gap-2 ${compact ? "" : "rounded-xl bg-black/30 px-3 py-2"}`}>
      <span className="relative shrink-0">
        <FighterRenderThumb charId={charId} size={compact ? 28 : 40} face load />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className={`block min-w-0 flex-1 truncate font-bold text-white ${compact ? "text-xs" : "text-sm"}`}>相手を探しています…（待機 {qpStatus.waitSec}秒）</span>
          {/* O-NEW93: エリートスマッシュの表示 (本家は QP 待機中にエリート表示がある)。
              elite はサーバーが fighter:quickplay-status / joinQuickplay 応答に載せる
              fighterIsElite の結果をそのまま使う (新しい判定式は作らない)。
              エリートでないときはタグを出さない。小さなタグのみでレイアウトは変えない。 */}
          {qpStatus.elite === true && (
            <span className={`shrink-0 rounded-full bg-amber-400 font-black text-slate-900 ${compact ? "px-1 py-px text-[10px]" : "px-2 py-0.5 text-xs"}`}>Elite</span>
          )}
        </span>
        <span className="mt-1 block h-1.5 w-full overflow-hidden rounded-full bg-white/15">
          <span className="block h-full rounded-full bg-amber-300 transition-all" style={{ width: `${Math.round(progress * 100)}%` }} />
        </span>
        {!compact && (
          <span className="mt-1 block text-sm text-white/80 tabular-nums">推定レート差 ±{qpStatus.allowedDiff}{typeof qpStatus.queueSize === "number" ? ` ・ 待機中 ${qpStatus.queueSize}人` : ""}</span>
        )}
        {!compact && (
          // N-BGM2: 離席しても対戦が見つかったらお知らせが届くことと、30秒
          // 無入力で放置判定にならないよう維持 ping を送っていることを示す。
          <span className="mt-1 block text-sm leading-snug text-white/80">このまま別の画面へ行っても、対戦が見つかったらお知らせします。待機中は自動で接続を保っています。</span>
        )}
      </span>
    </div>
  );
}

/** N-TOUR: オンライントーナメントの情報パネル (本家 SmashWiki「Online Tourney」)。
 * 固定ルール表の表示のみ。参加受付・トーナメント表・進行管理は未実装のため、
 * 参加ボタンは置かない (動かない見かけだけの UI は作らない)。 */
function OnlineTourneyPanel() {
  const kind = currentOnlineTourneyKind();
  const rules = ONLINE_TOURNEY_RULES[kind];
  return (
    <div className="rounded-2xl bg-white/5 p-3">
      <div className="text-sm font-bold text-white/90">オンライントーナメント (本日の開催)</div>
      <div className="mt-2 text-sm font-bold text-white">{rules.name}</div>
      <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-sm text-white/85">
        <span>人数</span><span className="text-white/90">{rules.players}</span>
        <span>形式</span><span className="text-white/90">{rules.mode}{rules.stocks ? `・${rules.stocks}ストック` : ""}</span>
        <span>制限時間</span><span className="text-white/90">{rules.timeLimitSec / 60}分</span>
        <span>FSメーター</span><span className="text-white/90">{rules.fsMeterOn ? "オン" : "オフ"}</span>
        <span>アイテム</span><span className="text-white/90">{rules.items}</span>
        <span>ステージ</span><span className="text-white/90">{rules.stage}</span>
      </div>
      <p className="mt-2 text-xs leading-snug text-white/80">
        1-on-1 とスマッシュは 2 日周期で交互に開催されます。イベントトーナメントは不定期開催です
        ({ONLINE_TOURNEY_EVENT_RULES.name}: {ONLINE_TOURNEY_EVENT_RULES.players})。
        トーナメントへの参加はまだできません (サーバー側の新規システムが必要です)。
      </p>
    </div>
  );
}

/** カラー選択 (196F): キャラ別 8色パレットのスウォッチ。色は本家のオルトコスチューム準拠。
    クリックで選択。スウォッチにフォーカス中は ←/→ キーでも切り替えられる。 */
function ColorSwatches({ charId, value, onChange }: { charId: CharacterId; value: number; onChange: (i: number) => void }) {
  return (
    <span className="inline-flex items-center gap-1" role="radiogroup" aria-label="カラー">
      {palettesOf(charId).map((p, ci) => (
        <button
          key={ci}
          type="button"
          role="radio"
          aria-checked={value === ci}
          title={`${p.name}${ci === 0 ? "（通常）" : ""}`}
          aria-label={`カラー${ci + 1} ${p.name}`}
          onClick={() => onChange(ci)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            const len = palettesOf(charId).length;
            const next = (value + (e.key === "ArrowRight" ? 1 : len - 1)) % len;
            onChange(next);
            const sib = (e.key === "ArrowRight" ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling) as HTMLElement | null;
            sib?.focus();
          }}
          className={`h-5 w-5 rounded-full ring-2 transition active:scale-90 ${value === ci ? "ring-white scale-110" : "ring-white/25 hover:ring-white/60"}`}
          style={{ background: p.main }}
        />
      ))}
    </span>
  );
}

/** N-0706-NEW7: アリーナボイスの相手の音声を鳴らす要素 (ストリームを
 * audio 要素へ渡すだけの小さいコンポーネント)。 */
function ArenaVoiceAudio({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    void el.play().catch(() => {});
    return () => { el.srcObject = null; };
  }, [stream]);
  return <audio ref={ref} autoPlay playsInline className="hidden" />;
}

/** V-2417-NEW1 / FS-NEW5: 切り札 (Final Smash) の発動中かどうか。
 * 実在するエンジン状態だけを読む: ファイター単位の fsActive / fsKind /
 * fsTriggerT と state.fsActive (将来の発動フラグ)。旧版は存在しないフィールド fsT・
 * finalSmashT と存在しない behavior "allOutAttack"・"gigaslash" を読んでいたため
 * 常に false だった。"gigaslash" はヒーローの切りふだで、ヒーローは xcord の
 * 20 キャラにいないため参照を除去。なお fsStandby (メーター満タンの待機中) は
 * 発動中ではないためポーズを妨げない。サーバー側でも同じ判定を行う
 * (クライアントは表示用の先行チェック)。
 * S-2511-NEW1 (1106) 注: 「切りふだ！」バッジの表示条件は fsTriggerT > 0
 * または fsStandby だが、この関数はポーズ可否の判定のため待機中を含めない。
 * 待機中にポーズを禁じると、メーター満タン (最大 20 秒の待機) の間ずっと
 * ポーズできなくなり本家と違う。バッジ側だけが OR 条件を使う。
 * V-2911-NEW214: fsTriggerT だけでは発動の全期間を覆えない (Team D の
 * 発動窓は 2 秒だがスーパーノヴァ/総攻撃は 2.1 秒・ファイナルブラスターは
 * 2.6 秒まで fsActive が残り、DK はフィニッシュで fsDur が延びて fsKind が
 * 残る。プローブ実測の乖離: カズヤ 0.6 秒・DK 0.3 秒・セフィロス/
 * ジョーカー 0.1 秒)。ローカルの isAnyFinalSmashActive (FighterGame.tsx)
 * およびエンジンの Special Zoom 抑止条件と同じ判定にする。 */
function isFinalSmashActive(state: MatchState | null): boolean {
  if (!state) return false;
  const s = state as unknown as Record<string, unknown>;
  if (s.fsActive === true) return true;
  for (const f of state.fighters ?? []) {
    const ff = f as unknown as Record<string, unknown>;
    if (ff.fsActive != null || ff.fsKind != null || (typeof ff.fsTriggerT === "number" && ff.fsTriggerT > 0)) return true;
  }
  return false;
}

// V-2911-NEW204: ポーズ自体を禁じる切りふだはオールアウトアタック (ジョーカー) と
// スーパーノヴァ (セフィロス) のみ (本家 Pause 頁。Camera 頁 + Pause 頁の突き合わせ)。
// xcord の切りふだ ID はエンジンの fsActive (fighterEngine.ts の fsBegin 呼び出し:
// "blastOMatic" | "supernova" | "allOutAttack" | "houseOfBoom" | "finalBlaster")。
// ギガスラッシュはヒーローの切りふだで xcord の 20 キャラにいないため対象外
// (セフィロスの切りふだは「supernova」)。fsActive が付かない経路
// (Team B / Team C の切りふだ) はポーズ可の側に倒す。なお fsStandby (待機中) は
// 発動中ではないため妨げない (isFinalSmashActive の注と同じ)。
function isPauseBlockingFinalSmashActive(state: MatchState | null): boolean {
  if (!state) return false;
  for (const f of state.fighters ?? []) {
    const fa = (f as unknown as Record<string, unknown>).fsActive;
    if (fa === "allOutAttack" || fa === "supernova") return true;
  }
  return false;
}

export default function FighterOnline({ onBackToTitle }: { onBackToTitle?: () => void } = {}) {
  const [phase, setPhase] = useState<Phase>("lobby");
  const [connected, setConnected] = useState(() => isSocketConnected());
  // 196O: サーバーに認証拒否された (JWT期限切れ・セッション失効) かどうか。
  // connect_error はクライアントのどこも聞いていなかったため、拒否が無言で
  // 「再接続中…」のままになっていた。拒否が分かったら再ログインを促す。
  const [authFailed, setAuthFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [matchCode, setMatchCode] = useState("");
  const [matchUrl, setMatchUrl] = useState("");
  const [stageId, setStageId] = useState<string>(STAGES[0].id);
  // O-NEW94: 特定ステージの第2・第3希望は廃止 (本家のクイックプレイに
  // 特定ステージの希望はない。形式希望は qpStageForm で送る)。選んだ
  // ステージ (stageId) はコード対戦の部屋のステージ・第1希望として使う。
  // P1-3 敗者のカウンターピック: 敗者が次戦のステージを指名する。
  const [counterPickStage, setCounterPickStage] = useState<string | null>(null);
  const counterPickStageRef = useRef<string | null>(null);
  counterPickStageRef.current = counterPickStage;
  // P1-3 キャラ変え再戦: 結果画面でキャラを選び直して再戦を申し込む。
  const [changeCharOpen, setChangeCharOpen] = useState(false);
  const changeCharOpenRef = useRef(false);
  changeCharOpenRef.current = changeCharOpen;
  const [changeCharId, setChangeCharId] = useState<CharacterId>("mario");
  const changeCharIdRef = useRef<CharacterId>("mario");
  changeCharIdRef.current = changeCharId;
  // P1-3 相手からのリマッチ申し込みに付いていた条件 (承諾時に使う)。
  const [rematchPickStage, setRematchPickStage] = useState<string | null>(null);
  const [rematchChangeChar, setRematchChangeChar] = useState(false);
  const rematchChangeCharRef = useRef(false);
  rematchChangeCharRef.current = rematchChangeChar;
  const [rematchRequestChar, setRematchRequestChar] = useState<CharacterId | null>(null);
  // P1-3 自分がキャラ変え再戦を申し込み中のときの新しいキャラ (待機表示用)。
  const [waitingChangeChar, setWaitingChangeChar] = useState<CharacterId | null>(null);
  // P1-3 自分が申し込んだリマッチの条件 (相手も申し込んだときの即承諾で再利用)。
  const pendingRematchOptsRef = useRef<FighterRematchOptions | null>(null);
  const [charId, setCharId] = useState<CharacterId>("mario");
  // P1-3: ソケットイベントのハンドラ (初回マウント時のクロージャ) から
  // 最新のキャラを読むための ref。
  const charIdRef = useRef<CharacterId>("mario");
  charIdRef.current = charId;
  // カラー選択 (196F): 描画ループは effect のため ref 経由で読む。色はカラー番号
  // (0-7) で持ち、描画時にキャラ別パレットの filter へ変換する。
  const [myColor, setMyColor] = useState(0);
  const myColorRef = useRef(0);
  useEffect(() => { myColorRef.current = myColor; }, [myColor]);
  // 対戦相手のカラー番号 (fighter:start の colors から読む。未受信は 0)。
  const oppColorRef = useRef(0);
  const [hoverChar, setHoverChar] = useState<CharacterId | null>(null); // 手カーソルの追従先 (P1-7)
  // ルール選択 (138 P0): オンラインもストック・制限時間を選べる (既定 3ストック・7分)。
  const [onlineStocks, setOnlineStocks] = useState(3);
  // S-2911-NEW154: タイム戦 (本家 Time)。ローカルと同じ既定 (ストック戦。
  // タイム戦にすると制限時間の指定がなければ 2:30)。サーバーは
  // fighter:create で読む (fighterNet.ts の createMatch 経由)。
  const [onlineTimeBattle, setOnlineTimeBattle] = useState(false);
  const [onlineDetailRulesOpen, setOnlineDetailRulesOpen] = useState(false); // C班 2026-12-07: コード対戦の詳細設定は既定で折りたたむ。
  // O-NEW84: オンライン対戦ではポーズ不可。既定 OFF で固定し、トグルは無効化する
  // (本家スマブラSP のオンライン対戦にポーズはない。V-2417-NEW1 の ON 既定は廃止)。
  // 作成時に fighter:create へ送るが、サーバー側で常に false にされる。
  const [onlinePausing, setOnlinePausing] = useState(false);
  // O-HP: 体力制 (staminaHp)。0 = 通常の％制、100/150/200/250/300 = そのHPで1ストック
  // (本家の範囲。10/50/500/999 は UI から除去し、サーバー側でも％制に落とす。N-HP-DEADOPT)。
  // ルールオブジェクトのフィールド名は staminaHp (ローカル側・オンラインラウンドと共通の契約)。
  // 送信は fighterNet.ts の createMatch/joinQuickplay 経由のため、そちらが staminaHp を
  // ペイロードに載せるようになったら有効になる (それまでは UI の選択だけ)。
  const [onlineStaminaHp, setOnlineStaminaHp] = useState(0);
  const [onlineTimeLimit, setOnlineTimeLimit] = useState(420);
  // N-FFA-UI: コード対戦の人数 (2/3/4。既定 2 人)。
  const [onlinePlayerCount, setOnlinePlayerCount] = useState(2);
  // N-HOSTSTAGE: アリーナのステージ種別 (本家: 種別のみ選ぶ。既定はランダム)。
  const [onlineStageMode, setOnlineStageMode] = useState<FighterStageMode>("random");
  // N-QP-FSITEM / N-QP-TEAM: FSメーター・アイテム・チーム戦 (コード対戦のルール)。
  const [onlineFsMeterOn, setOnlineFsMeterOn] = useState(false);
  // S-2511-NEW2 (1106): アイテムは未実装のためトグルを無効化した (setter は
  // 使わないため持たない)。フィールド自体は残し、createMatch への受け渡しは従来通り。
  const [onlineItemsOn] = useState(false);
  const [onlineTeamMode, setOnlineTeamMode] = useState(false);
  // S-2211-02/03-B: ふっとび率・ハザード (コード対戦のルール。既定 1.0倍・オン)。
  const [onlineLaunchRate, setOnlineLaunchRate] = useState(1);
  const [onlineHazardsOn, setOnlineHazardsOn] = useState(true);
  // R-1906-NEW3/NEW4: コード対戦のダメージハンデ (自分と相手の開始時ダメージ)・アンダードッグブースト。
  const [onlineHandicaps, setOnlineHandicaps] = useState<number[]>([0, 0]);
  const [onlineUnderdogBoost, setOnlineUnderdogBoost] = useState(false);
  // N-TEAM-ATK: 味方攻撃 (既定オフ。本家 SmashWiki「Team Battle」: 既定は
  // 味方攻撃オフ、オプションでオン。オンラインのチーム戦は常に無効だが、
  // xcord のコード対戦 (アリーナ) ではホストがオンにできる)。
  const [onlineTeamAttack, setOnlineTeamAttack] = useState(false);
  // S-2511-NEW10 (1906): 味方の半透明切替 (本家 Ultimate: ローカル無線・
  // オンラインで味方を半透明にするか切り替えられる。既定オン)。
  const [teammateTranslucent, setTeammateTranslucent] = useState(true);
  const teammateTranslucentRef = useRef(true);
  teammateTranslucentRef.current = teammateTranslucent;
  // N-QP-TEAM: 参加時の自分のチーム (0=赤 / 1=青。チーム戦のときだけ使う)。
  const [joinTeam, setJoinTeam] = useState(0);
  // N-FFA-UI: ロビーの参加者一覧 (fighter:lobby で届く。待機中の表示用)。
  const [lobbyPlayers, setLobbyPlayers] = useState<FighterLobbyInfo | null>(null);
  // N-ARENA: 専用部屋 (バトルアリーナ) + 観戦の状態。
  // 観戦中は phase "fight" で描画するが、入力は送らない (spectatingRef で判定)。
  const [spectating, setSpectating] = useState(false);
  const spectatingRef = useRef(false);
  spectatingRef.current = spectating;
  const [specSnapshot, setSpecSnapshot] = useState<FighterSpectatorSnapshot | null>(null);
  const [specCount, setSpecCount] = useState(0);
  const [arenaInfo, setArenaInfo] = useState<FighterArenaInfo | null>(null);
  const [arenaRules, setArenaRules] = useState<FighterArenaRules | null>(null);
  const arenaRulesRef = useRef<FighterArenaRules | null>(null);
  arenaRulesRef.current = arenaRules;
  const [arenaUpdate, setArenaUpdate] = useState<FighterArenaUpdate | null>(null);
  const [isArenaHost, setIsArenaHost] = useState(false);
  // N-ARENA: 専用部屋の作成フォーム (ストック1〜9・時間0〜720秒・
  // ステージ種別・対戦人数2/4人・観戦上限0〜8人・パスワード任意)。
  const [arenaStocks, setArenaStocks] = useState(3);
  // S-2911-NEW154: タイム戦 (本家 Time)。ローカルと同じ既定 (ストック戦。
  // タイム戦にすると制限時間の指定がなければ 2:30)。作成時は
  // fighter:create、変更時は fighter:arena-rules でサーバーへ送る。
  const [arenaTimeBattle, setArenaTimeBattle] = useState(false);
  const [arenaTimeLimit, setArenaTimeLimit] = useState(420);
  const [arenaStageMode, setArenaStageMode] = useState<FighterStageMode>("random");
  const [arenaMaxPlayers, setArenaMaxPlayers] = useState(2);
  const [arenaMaxSpectators, setArenaMaxSpectators] = useState(8);
  const [arenaPassword, setArenaPassword] = useState("");
  // N-2306-NEW1: ローテーション・タイプ (作成フォーム用。既定は下位1人・誰でもOK)。
  const [arenaRotation, setArenaRotation] = useState<FighterArenaRotation>("bottom-one-leaves");
  const [arenaType, setArenaType] = useState<FighterArenaType>("open");
  // N-0706-NEW6: 部屋BGM (ロビー曲。既定はおまかせ)。作成・ルール変更で送る。
  const [arenaBgm, setArenaBgm] = useState("default");
  // N-0706-NEW7: ボイスチャット可否 (作成・ルール変更で送る。既定オフ)。
  const [arenaVoiceEnabled, setArenaVoiceEnabled] = useState(false);
  // R-1906-NEW3/NEW4/NEW7: アリーナの先に○勝 (0 = なし)・ダメージハンデ (スロット順)・アンダードッグブースト。
  const [arenaFirstTo, setArenaFirstTo] = useState(0);
  const [arenaHandicaps, setArenaHandicaps] = useState<number[]>([0, 0, 0, 0]);
  const [arenaUnderdogBoost, setArenaUnderdogBoost] = useState(false);
  // N-0706-NEW7: アリーナボイスの参加状態 (参加者向け。voiceEnabled の部屋だけ表示)。
  const [arenaVoiceJoined, setArenaVoiceJoined] = useState(false);
  const [arenaVoiceMuted, setArenaVoiceMutedState] = useState(false);
  const [arenaVoicePeers, setArenaVoicePeers] = useState<FighterArenaVoicePeer[]>([]);
  const [arenaVoiceStreams, setArenaVoiceStreams] = useState<{ socketId: string; stream: MediaStream }[]>([]);
  const [arenaVoiceBusy, setArenaVoiceBusy] = useState(false);
  const [arenaVoiceError, setArenaVoiceError] = useState<string | null>(null);
  // N-0706-NEW8: ランダム観戦 (勝者予想・プレディクションポイント)。
  const [specReplayId, setSpecReplayId] = useState<string | null>(null);
  const specReplayIdRef = useRef<string | null>(null);
  specReplayIdRef.current = specReplayId;
  const [specPlayers, setSpecPlayers] = useState<{ name: string; charId: CharacterId }[]>([]);
  const [specPredicted, setSpecPredicted] = useState<number | null>(null);
  const specPredictedRef = useRef<number | null>(null);
  specPredictedRef.current = specPredicted;
  // N-2506-NEW-C (0706): 2位予想のスロット番号 (1 始まり。4人乱闘でのみ有効)。
  // 勝者予想と独立に選べ、片方だけでも送れる。サーバーは最新のペアで上書き
  // 保存するため、選び直すときは両方を一緒に送り直す。
  const [specPredictedSecond, setSpecPredictedSecond] = useState<number | null>(null);
  const specPredictedSecondRef = useRef<number | null>(null);
  specPredictedSecondRef.current = specPredictedSecond;
  const [specResult, setSpecResult] = useState<{ points?: number; streak?: number; correct?: boolean; winnerCorrect?: boolean; secondCorrect?: boolean | null; secondGained?: number; secondStatus?: string } | null>(null);
  const specFinishSentRef = useRef(false);
  const [specRandomBusy, setSpecRandomBusy] = useState(false);
  const [specNoReplay, setSpecNoReplay] = useState(false);
  // N-0706-NEW6: アリーナのロビー曲。待機中 (ロビー画面) のときだけ、
  // 部屋の bgm をサイト共通プレイヤーで再生する (試合中の BGM では
  // ない。試合開始時は applyStageMusic がステージ曲へ切り替える)。
  // bgm が "default"・未設定のときは既定曲のまま (変えない)。
  useEffect(() => {
    if (phase !== "waiting" || !arenaRules) return;
    const bgm = sanitizeArenaBgm(arenaRules.bgm);
    if (bgm === "default") return;
    try {
      if (getIllitPlayerState().songId === bgm) return;
    } catch { /* 読めなくても再生を試みる */ }
    setIllitBgmSong(bgm);
    notifyIllitBgmChanged();
  }, [phase, arenaRules?.bgm]);
  // N-2306-NEW1/3: 待機列・ログ・試合数・連勝数 (arena-info / arena-update で更新)。
  const [arenaQueue, setArenaQueue] = useState<FighterArenaQueueEntry[]>([]);
  const [arenaLog, setArenaLog] = useState<FighterArenaLogEntry[]>([]);
  // O-NEW87: アリーナログの全件表示 (展開時は全件、閉じると直近5件に戻る)。
  const [arenaLogExpanded, setArenaLogExpanded] = useState(false);
  const [arenaBattles, setArenaBattles] = useState(0);
  const [arenaStreaks, setArenaStreaks] = useState<{ userId: string; name: string; streak: number }[]>([]);
  // N-2306-NEW7: 試合中の入室で次試合まで待たされている観戦 (spec-state が来たら消える)。
  const [specPending, setSpecPending] = useState(false);
  // N-2306-NEW4: 自分が待機列に入っているときの順番 (入っていなければ null)。
  const [myQueuePosition, setMyQueuePosition] = useState<number | null>(null);
  // N-ARENA: コード参加・観戦のフォーム (コード＋パスワード)。
  const [arenaJoinCode, setArenaJoinCode] = useState("");
  const [arenaJoinPassword, setArenaJoinPassword] = useState("");
  // O-NEW88: 一覧の行ごとのパスワード入力欄 (行のパスワードを優先する。参加フォームとは別管理)。
  const [arenaListPasswords, setArenaListPasswords] = useState<Record<string, string>>({});
  // O-NEW85: 公開アリーナ一覧 (fighter:list-arenas)。フィルタは既存の3種のみ。
  const [arenaListPublic, setArenaListPublic] = useState<FighterArenaListEntry[]>([]);
  const [arenaListFriends, setArenaListFriends] = useState<FighterArenaListEntry[]>([]);
  const [arenaListBusy, setArenaListBusy] = useState(false);
  const [arenaListError, setArenaListError] = useState<string | null>(null);
  const [arenaListType, setArenaListType] = useState<FighterArenaType | "">("");
  const [arenaListMaxPlayers, setArenaListMaxPlayers] = useState<number | "">("");
  const [arenaListTeam, setArenaListTeam] = useState<"" | "on" | "off">("");
  const [arenaInfoBusy, setArenaInfoBusy] = useState(false);
  // N-ARENA: 観戦描画用のローカル MatchState (spec-state から組み立てる。
  // createLocalMatch で土台を作り、毎スナップショットで位置・%・ストックを上書きする)。
  const specBaseRef = useRef<MatchState | null>(null);
  // RT-P1-8: スナップショット途絶 (同期切れ) の表示用。fighterNet.ts の
  // onSyncStall で受け取る。true の間だけ HUD 付近に「同期中…」を出す。
  const [syncStalled, setSyncStalled] = useState(false);
  // RT-P1-2: 部屋が閉じられた理由の表示用 (作成者離脱・5分掃除)。
  // resetToLobby() へ戻る前にトースト／エラーで一度だけ知らせる。
  const [roomClosedReason, setRoomClosedReason] = useState<string | null>(null);
  // S-CTL1: タップジャンプ・スティック感度 (本家のコントローラー設定)。
  // コード対戦では作成者の設定が部屋全体に適用される (対戦相手の設定は使わない)。
  // クイックプレイは既定値 (ON・中)。
  const [ctlSettings, setCtlSettings] = useState<CtlSettings>(() => loadCtlSettings());
  const updateCtlSettings = (s: CtlSettings) => { setCtlSettings(s); saveCtlSettings(s); };
  const ctlSettingsRef = useRef(ctlSettings);
  useEffect(() => { ctlSettingsRef.current = ctlSettings; }, [ctlSettings]);
  // O-NEW97: クイックプレイのルール系統 (本家 SmashWiki「Quickplay」:
  // タイム制は 2:00/2:30/3:00・ストックなし、ストック制は 1〜3本・3:00〜7:00)。
  // 既定はストック制 (従来の qpStocks=3・qpTimeLimit=420 を維持)。
  // コード対戦 (フレンド戦) のルール (onlineStocks/onlineTimeLimit) とは別に持つ。
  const [qpStocks, setQpStocks] = useState(3);
  const [qpMode, setQpMode] = useState<"stock" | "time">("stock");
  // O-NEW97: モード切替時の時間の正規化 (無効な組み合わせが残らないようにする。
  // タイム制へ: 2:00/2:30/3:00 以外なら 3:00。ストック制へ: 2:00/2:30 なら 3:00)。
  const setQpModeNormalized = (m: "stock" | "time") => {
    setQpMode(m);
    if (m === "time") { if (qpTimeLimit !== 120 && qpTimeLimit !== 150 && qpTimeLimit !== 180) setQpTimeLimit(180); }
    else if (qpTimeLimit === 120 || qpTimeLimit === 150) setQpTimeLimit(180);
  };
  const [qpDetailRulesOpen, setQpDetailRulesOpen] = useState(false); // C班 2026-12-07: クイックプレイの詳細設定は既定で折りたたむ。
  const [qpStaminaHp, setQpStaminaHp] = useState(0);
  const [qpTimeLimit, setQpTimeLimit] = useState(420);
  // N-STAGEFORM: クイックプレイのステージ形式の希望 (既定はランダム)。
  const [qpStageForm, setQpStageForm] = useState<FighterStageForm>("random");
  // N-FFA-UI: クイックプレイの希望人数 (2/3/4。既定 2 人)。
  const [qpPlayerCount, setQpPlayerCount] = useState(2);
  // N-QP-FSITEM / N-QP-TEAM: FSメーター・アイテム・チーム戦の希望 (チーム戦は 4 人のときだけ)。
  const [qpFsMeterOn, setQpFsMeterOn] = useState(false);
  const [qpItemsOn, setQpItemsOn] = useState(false);
  const [qpTeamMode, setQpTeamMode] = useState(false);
  // S-2211-02/03-B: ふっとび率・ハザードの希望 (QP。既定 1.0倍・オン)。
  const [qpLaunchRate, setQpLaunchRate] = useState(1);
  const [qpHazardsOn, setQpHazardsOn] = useState(true);
  // R-1906-NEW3/NEW4: クイックプレイのダメージハンデ (自分の開始時ダメージ)・アンダードッグブースト。
  const [qpHandicaps, setQpHandicaps] = useState<number[]>([0, 0]);
  const [qpUnderdogBoost, setQpUnderdogBoost] = useState(false);
  // O-COOP: 協力プレイ (同じ端末の2人目と組んで 2v2)。4人チーム戦のときだけ使える。
  // サーバー対応済み (N-2306-2: 旧「準備中」注意書きは削除)。
  const [onlineCoop, setOnlineCoop] = useState(false);
  // O-COOP: 相方 (同じ端末の2人目) のキャラ。既定はリンク。
  const [coopCharId, setCoopCharId] = useState<CharacterId>("link");
  // O-COOP: 協力プレイ中の相方スロット (fighter:start の coop 応答で決まる)。
  // 入力ループが毎ティック読むため ref で持つ。
  const coopActiveRef = useRef(false);
  // O-QOFF: クイックプレイの「ルールおまかせ」。オンにするとルールを問わず
  // 広く相手を探し、対戦ルールは相手のルールになる (コード対戦には影響しない)。
  const [onlineRuleAny, setOnlineRuleAny] = useState(false);
  // リザルトの段階表示 (138 / V-T3c): 0 = GAME!/TIME! + 勝利！ → 1 = 勝利ポーズ → 2 = パネル。
  const [resultStage, setResultStage] = useState(0);
  // V-T3d: 勝利ポーズ選択 (十字キー上・右・左で 3 種から選ぶ。表示は肖像の構図違いのみ)。
  const [victoryPoseIdx, setVictoryPoseIdx] = useState(0);
  // V-2106-11: アピール定型文の回転番号 (試合ごとに +1)。
  const tauntMsgIdxRef = useRef(0);
  // V-T1c: 通算 KO 数 (セレクト画面の KO スター用)。
  const [koStars, setKoStars] = useState<Record<string, number>>(() => loadKoStars());
  // 196L: 勝利時の紙吹雪 (本家の勝利画面の紙吹雪。ClickerGame と同じ 12 枚)。
  const [resultConfetti, setResultConfetti] = useState<{ id: number; left: number; delay: number; dur: number; color: string; size: number }[]>([]);
  const resultConfettiIdRef = useRef(0);
  const [countdownNum, setCountdownNum] = useState<string | null>(null);
  const [goFlash, setGoFlash] = useState(false);
  // V-2911-NEW213: サドンデス開始バナー「SUDDEN DEATH」(本家 SmashWiki
  // 「Sudden Death」。ローカルと同じくバナー 1.6 秒 → GO! 0.8 秒)。
  const [sdBanner, setSdBanner] = useState(false);
  const [sdGoFlash, setSdGoFlash] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [mySlot, setMySlot] = useState<number | null>(null);
  const [opponentName, setOpponentName] = useState("");
  const [endInfo, setEndInfo] = useState<FighterEndInfo | null>(null);
  // V-T3b: 詳細スタッツ (画面側で集計した回数系。試合終了時に DETAIL_STATS から凍結)。
  // N-FFA-UI: 詳細スタッツは人数分の配列 (2〜4 人)。
  const [detailStats, setDetailStats] = useState<{ grabs: number[]; throws: number[]; edgeGrabs: number[]; projectiles: number[]; groundAttacks: number[]; airAttacks: number[]; smashAttacks: number[]; maxLaunchSpeed: number[]; maxLauncherSpeed: number[] } | null>(null);
  // ONL-NEW-13: スマッシュタグ (最近対戦した相手の記録。端末内の localStorage に保存)。
  const [smashTags, setSmashTags] = useState<SmashTagEntry[]>(() => loadSmashTags());
  // P2-6: 試合終了後に相手が抜けたかどうか (再招待ボタンの表示用)。
  const [opponentLeft, setOpponentLeft] = useState(false);
  // P0-3 リマッチ: idle = 通常 / waiting = 申し込み済み・相手の返答待ち / prompt = 相手から申し込まれた。
  const [rematchState, setRematchState] = useState<"idle" | "waiting" | "prompt">("idle");
  const [rematchFrom, setRematchFrom] = useState("");
  // R-P1-2: 終了済みの試合への再参加で結果画面を出し直したかどうか。
  // true のとき段階表示 (GAME! → 勝利ポーズ) を飛ばしてパネルを即表示する。
  const [resultRedisplay, setResultRedisplay] = useState(false);
  // R-P1-6: リマッチの受付期限 (サーバーの rematchExpiresAt。終了から180秒)。
  // 残り秒数を 1 秒ごとに更新して表示し、期限切れで待機・申し込み受け付けを解除する。
  const rematchDeadlineRef = useRef<number | null>(null);
  const [rematchRemainSec, setRematchRemainSec] = useState<number | null>(null);
  const [rematchExpired, setRematchExpired] = useState(false);
  // P0-4 切断グレース中の表示 (サーバーが試合を一時停止する。表示だけがこちらの仕事)。
  const [opponentReconnecting, setOpponentReconnecting] = useState(false);
  // V-2417-NEW1: オンラインのポーズ (バトルアリーナ型の部屋主ルール)。
  // pauseInfo が null でない間は両クライアント共通でシミュレーション停止
  // (サーバーが simTick を止め、スナップショットも止まるため描画は凍結する。
  // タイマーも進まない)。メニュー操作 (カメラ・技表) はローカルUIのみ。
  // 再開と「試合をやめる」だけが共有状態を変える。
  // matchPausing: 今の試合のルール (fighter:start で受ける。null = 旧サーバーで不明)。
  const [matchPausing, setMatchPausing] = useState<boolean | null>(null);
  const [pauseInfo, setPauseInfo] = useState<{ by: number; tick: number; untilMs: number | null; pausesLeft: number | null } | null>(null);
  const [pauseMenuTab, setPauseMenuTab] = useState<"main" | "camera">("main");
  const [pauseCam, setPauseCam] = useState({ zoom: 1, dx: 0, dy: 0 });
  // V-2911-NEW187: ポーズカメラのフィルター16種 (本家「Camera」: ポーズカメラは16種の
  // フィルター。オンラインのポーズはサーバー承認制のため、フィルター・フレームは
  // ローカル表示のみに適用し、サーバーへは送信しない。ローカル側と同一の16種)。
  type PauseFilter = "none" | "mono" | "sepia" | "vivid" | "twotone" | "warm" | "cool" | "retro" | "noir" | "pop" | "soft" | "dramatic" | "pastel" | "invert" | "poster" | "golden" | "night";
  const PAUSE_FILTER_IDS: PauseFilter[] = ["none", "mono", "sepia", "vivid", "twotone", "warm", "cool", "retro", "noir", "pop", "soft", "dramatic", "pastel", "invert", "poster", "golden", "night"];
  const PAUSE_FILTER_LABELS: Record<PauseFilter, string> = { none: "なし", mono: "モノクロ", sepia: "セピア", vivid: "ビビッド", twotone: "ツートーン", warm: "ウォーム", cool: "クール", retro: "レトロ", noir: "ノワール", pop: "ポップ", soft: "ソフト", dramatic: "ドラマチック", pastel: "パステル", invert: "ネガ", poster: "ポスター", golden: "ゴールデン", night: "ナイト" };
  const [pauseFilter, setPauseFilter] = useState<PauseFilter>("none");
  const pauseFilterCss: Record<PauseFilter, string> = { none: "", mono: "grayscale(1)", sepia: "sepia(0.75)", vivid: "saturate(1.7) contrast(1.12)", twotone: "grayscale(1) contrast(2.4) brightness(1.15)", warm: "sepia(0.45) saturate(1.4)", cool: "sepia(0.25) hue-rotate(165deg) saturate(1.3)", retro: "sepia(0.6) contrast(0.92) brightness(1.06)", noir: "grayscale(1) contrast(1.6) brightness(0.92)", pop: "saturate(2) contrast(1.25)", soft: "brightness(1.12) saturate(0.9) contrast(0.9)", dramatic: "contrast(1.5) saturate(1.3) brightness(0.95)", pastel: "saturate(0.7) brightness(1.15) contrast(0.85)", invert: "invert(1)", poster: "contrast(1.8) saturate(1.6)", golden: "sepia(0.9) saturate(1.6) hue-rotate(-12deg)", night: "brightness(0.7) contrast(1.2) hue-rotate(200deg) saturate(1.2)" };
  // V-2911-NEW188: ポーズカメラのフレーム20種 (本家「Camera」: ポーズカメラは20種のフレーム。
  // 内訳は右下の黒いゲームロゴの例示のみのため、本家らしい20種を CSS の縁装飾で
  // 近似する。なし＋20種。見た目・名前は未確認のため近似扱い。ローカル表示のみ)。
  type PauseFrame = "none" | "black" | "white" | "gold" | "silver" | "red" | "blue" | "green" | "pink" | "purple" | "orange" | "rainbow" | "checker" | "dots" | "stripes" | "logo" | "stars" | "hearts" | "flame" | "ice" | "wood";
  const PAUSE_FRAME_IDS: PauseFrame[] = ["none", "black", "white", "gold", "silver", "red", "blue", "green", "pink", "purple", "orange", "rainbow", "checker", "dots", "stripes", "logo", "stars", "hearts", "flame", "ice", "wood"];
  const PAUSE_FRAME_LABELS: Record<PauseFrame, string> = { none: "なし", black: "黒", white: "白", gold: "金", silver: "銀", red: "赤", blue: "青", green: "緑", pink: "ピンク", purple: "紫", orange: "オレンジ", rainbow: "虹", checker: "チェッカー", dots: "ドット", stripes: "ストライプ", logo: "ゲームロゴ", stars: "スター", hearts: "ハート", flame: "炎", ice: "氷", wood: "木目" };
  const PAUSE_FRAME_STYLES = { black: { boxShadow: "inset 0 0 0 16px rgba(0,0,0,0.92)" }, white: { boxShadow: "inset 0 0 0 16px rgba(255,255,255,0.92)" }, gold: { boxShadow: "inset 0 0 0 16px #d4af37, inset 0 0 0 19px rgba(255,255,255,0.7)" }, silver: { boxShadow: "inset 0 0 0 16px #c0c0c0, inset 0 0 0 19px rgba(255,255,255,0.7)" }, red: { boxShadow: "inset 0 0 0 16px #dc2626" }, blue: { boxShadow: "inset 0 0 0 16px #2563eb" }, green: { boxShadow: "inset 0 0 0 16px #16a34a" }, pink: { boxShadow: "inset 0 0 0 16px #ec4899" }, purple: { boxShadow: "inset 0 0 0 16px #9333ea" }, orange: { boxShadow: "inset 0 0 0 16px #ea580c" }, rainbow: { border: "16px solid transparent", borderImage: "linear-gradient(90deg,#ef4444,#f59e0b,#22c55e,#06b6d4,#3b82f6,#a855f7) 1" }, checker: { boxShadow: "inset 0 0 0 16px #111111, inset 0 0 0 19px rgba(255,255,255,0.85), inset 0 0 0 22px #111111" }, dots: { boxShadow: "inset 0 0 0 16px rgba(17,17,17,0.92)", border: "3px dotted rgba(255,255,255,0.8)" }, stripes: { boxShadow: "inset 0 0 0 16px #dc2626, inset 0 0 0 20px #ffffff, inset 0 0 0 24px #dc2626" }, logo: { boxShadow: "inset 0 0 0 16px rgba(0,0,0,0.92)" }, stars: { boxShadow: "inset 0 0 0 16px #facc15, inset 0 0 0 19px rgba(255,255,255,0.8), 0 0 24px rgba(250,204,21,0.45)" }, hearts: { boxShadow: "inset 0 0 0 16px #f472b6, inset 0 0 0 19px rgba(255,255,255,0.7)" }, flame: { boxShadow: "inset 0 0 0 16px #f97316, inset 0 0 0 20px #dc2626" }, ice: { boxShadow: "inset 0 0 0 16px #bae6fd, inset 0 0 0 19px rgba(255,255,255,0.9), 0 0 24px rgba(186,230,253,0.5)" }, wood: { boxShadow: "inset 0 0 0 16px #8b5a2b, inset 0 0 0 19px #5d3a1a" } };
  const [pauseFrame, setPauseFrame] = useState<PauseFrame>("none");
  const [pauseQuitArmed, setPauseQuitArmed] = useState(false);
  const [pauseRemainSec, setPauseRemainSec] = useState<number | null>(null);
  // V-2417-NEW1: ソケットハンドラ・入力ループ・キーボード (マウント時に1度だけ
  // 登録される effect) から最新のポーズ状態を読むための ref。
  const pauseInfoRef = useRef<typeof pauseInfo>(null);
  pauseInfoRef.current = pauseInfo;
  const matchPausingRef = useRef<boolean | null>(null);
  matchPausingRef.current = matchPausing;
  const opponentReconnectingRef = useRef(false);
  opponentReconnectingRef.current = opponentReconnecting;
  const pauseRequestAtRef = useRef(0);
  const pauseTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const padPausePrevRef = useRef(false);
  const [copied, setCopied] = useState(false);
  const [showMoves, setShowMoves] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  // O-NEW90: 通報モーダル (対象・理由・詳細)。理由は任天堂公式の区分に合わせた5つ。
  const [reportTarget, setReportTarget] = useState<{ userId: string; name: string } | null>(null);
  const [reportReason, setReportReason] = useState<FighterReportReason>("不適切なニックネーム");
  const [reportDetails, setReportDetails] = useState("");
  const [reportBusy, setReportBusy] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  // V-2417-NEW1: キーボード effect (マウント時に1度だけ登録) からモーダルの
  // 開閉を読むための ref (Esc はモーダルが開いていれば閉じる、無ければポーズ)。
  const showHelpRef = useRef(false);
  showHelpRef.current = showHelp;
  const showMovesRef = useRef(false);
  showMovesRef.current = showMoves;
  // サウンドのミュート (fighterSounds の localStorage 設定と連動。上部バーのボタンで切替)。
  const [fighterMuted, setFighterMutedUi] = useState<boolean>(() => isFighterMuted());
  const toggleFighterMute = () => {
    const next = !fighterMuted;
    setFighterMuted(next);
    setFighterMutedUi(next);
    // ON にした直後は確認のビープを鳴らす (クリック直後のため AudioContext は running)。
    if (!next) { ensureFighterAudio(); playOnlineSfx("select"); }
  };
  // 3D 表示 (既定 OFF。WebGL が使えない・失敗した場合は自動で 2D に戻る)。
  const [use3d, setUse3d] = useState(false);
  // 描画ループは [phase] 固定の effect のため、3D の ON/OFF は ref 経由で読む。
  const use3dRef = useRef(false);
  useEffect(() => { use3dRef.current = use3d; }, [use3d]);
  // V-2106-15: レーダーのサイズ (本家はオプションで小さく／消せる)。
  // 大 → 小 → OFF → 大の順に切り替え。localStorage に保存。
  const [radarSize, setRadarSize] = useState<"large" | "small" | "off">(() => {
    try {
      const v = localStorage.getItem("xcord-fighter-radar");
      return v === "small" || v === "off" ? v : "large";
    } catch { return "large"; }
  });
  const radarSizeRef = useRef<"large" | "small" | "off">("large");
  useEffect(() => {
    radarSizeRef.current = radarSize;
    try { localStorage.setItem("xcord-fighter-radar", radarSize); } catch { /* ignore */ }
  }, [radarSize]);
  // V-1706-16: ステージ形式 (Ω/戦場化) を描画ループへ渡すための ref (終点の背景遷移の有無)。
  // サーバーの fighter:start で解決済みの形式が届く。
  const stageFormRef = useRef<StageForm>("normal");
  const wrapRef = useRef<HTMLDivElement>(null);
  const { isFullscreen, toggleFullscreen } = useFullscreen(wrapRef);
  const [padName, setPadName] = useState<string | null>(null);
  const [padMapping, setPadMapping] = useState<PadMapping>(() => loadPadMapping());
  const padMappingRef = useRef(padMapping);
  const [rebindAction, setRebindAction] = useState<PadAction | null>(null);
  // C-CTL-PAD: パッドの Cスティック (右スティック) 用の状態。モードは
  // ローカルと共通の設定 (fighterKeyConfig の cstick) を試合開始時に読む。
  const cstickRef = useRef<CStickState>({ dir: 0, since: 0, fired: false });
  // O-NEW92: キーボード Cスティック用の状態。ローカル (FighterGame の
  // cstickRef / padCstickRef) と同じくパッド用とは別に管理する
  // (since/fired が混ざらないよう)。
  const kbCstickRef = useRef<CStickState>({ dir: 0, since: 0, fired: false });
  useEffect(() => { padMappingRef.current = padMapping; }, [padMapping]);
  useEffect(() => {
    const update = () => {
      const p = firstPad();
      setPadName(p ? p.id : null);
    };
    update();
    window.addEventListener("gamepadconnected", update);
    window.addEventListener("gamepaddisconnected", update);
    return () => {
      window.removeEventListener("gamepadconnected", update);
      window.removeEventListener("gamepaddisconnected", update);
    };
  }, []);
  useEffect(() => {
    if (!rebindAction) return;
    const timer = setInterval(() => {
      const pad = firstPad();
      if (!pad) return;
      const idx = firstPressedPadButton(pad);
      if (idx < 0) return;
      const next = { ...padMappingRef.current, [rebindAction]: [idx] };
      padMappingRef.current = next;
      setPadMapping(next);
      savePadMapping(next);
      setRebindAction(null);
    }, 80);
    return () => clearInterval(timer);
  }, [rebindAction]);
  const resetPadMapping = () => {
    const next = clonePadMapping(DEFAULT_PAD_MAPPING);
    padMappingRef.current = next;
    setPadMapping(next);
    savePadMapping(next);
  };
  const [hud, setHud] = useState<FighterHud | null>(null);
  // P0-B: サーバーからの回線統計 (2秒ごと)。HUD の RTT・遅延・品質表示用。
  // hud とは別 state (netstats は state チャンネルとは別経路で届く)。
  const [net, setNet] = useState<FighterNetStats | null>(null);
  // P0-H: 切断ペナルティの警告 / 利用停止期限 (fighter:create/join の応答から)。
  // O-GRIEF: grief が true なら利用停止の理由は放置・自滅 (表示文言を変える)。
  const [penalty, setPenalty] = useState<{ warning?: string; suspendedUntil?: number; grief?: boolean } | null>(null);
  // N-TAG-ECON: ファイターのゴールド残高 (永続化。タグ売却・チャレンジ報酬・試合報酬で増える)。
  const [gold, setGold] = useState(0);
  // O-BGM: オンライン対戦のトースト通知 (マッチング成立・試合開始・結果)。
  // 控えめな1行表示で、4秒で消える。
  const [onlineToast, setOnlineToast] = useState<{ id: number; text: string } | null>(null);
  const onlineToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showOnlineToast = (text: string) => {
    if (onlineToastTimerRef.current) clearTimeout(onlineToastTimerRef.current);
    const id = Date.now();
    setOnlineToast({ id, text });
    onlineToastTimerRef.current = setTimeout(() => setOnlineToast((prev) => (prev && prev.id === id ? null : prev)), 4000);
  };
  // P1-1: クイックプレイの待機中通知・自分のキャラ別レート。
  const [qpStatus, setQpStatus] = useState<FighterQuickplayStatus | null>(null);
  const [myRatings, setMyRatings] = useState<FighterRatingEntry[] | null>(null);
  // O-RGSP: ロースターGSP (全キャラの戦闘力の平均。未プレイは 1500)。
  const [rosterGsp, setRosterGsp] = useState<number | null>(null);
  // ?netdbg=1: デバッグオーバーレイ (D/K/RTT/drops) を出す。
  const [netdbg, setNetdbg] = useState(false);
  // P0-G: ロビーで選択したキャラのレンダー読み込み完了時の再描画用。
  const [, setLobbyRenderTick] = useState(0);
  // DM 招待
  const [inviteQuery, setInviteQuery] = useState("");
  const [inviteResults, setInviteResults] = useState<SearchedUser[]>([]);
  const [inviteSent, setInviteSent] = useState<string | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // 3D 表示 (WebGL ビルボード) 用。失敗したら 2D にフォールバックする。
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // DRAWP-T1: 3D 用キャンバスの rect キャッシュ (CSS サイズが変わったときだけ測り直す)。
  const glRectCacheRef = useRef<{ width: number; height: number } | null>(null);
  const renderer3dRef = useRef<FighterRenderer3D | null>(null);
  const stateRef = useRef<MatchState | null>(null);
  const keysRef = useRef<Set<string>>(new Set());
  const edgeRef = useRef<Set<string>>(new Set());
  // O-COOP: 協力プレイの 2人目 (同じ端末) のキー配置と押下状態。
  // 配置は FighterGame と同じ設定ファイル (fighterKeyConfig の p2) を読む。
  const coopKeyMapRef = useRef<{ left: string; right: string; jump: string; up: string; shield: string; attack: string; special: string; grab: string; taunt: string; down: string } | null>(null);
  const coopKeysRef = useRef<Set<string>>(new Set());
  const coopEdgeRef = useRef<Set<string>>(new Set());
  const touchRef = useRef<{ left: boolean; right: boolean; jump: boolean; attack: boolean; shield: boolean; up: boolean; down: boolean; special: boolean; grab: boolean; taunt: boolean }>({ left: false, right: false, jump: false, attack: false, shield: false, up: false, down: false, special: false, grab: false, taunt: false });
  // カメラ (本家風: 2人の中心を追い、離れるほど引く)。描画ループでなめらかに追従する。
  const camRef = useRef({ scale: 1.2, x: STAGE_W / 2, y: 340 });
  // カメラ演出用の状態 (CAMERA §33)。
  const prevSpecialRef = useRef(false);
  const prevFinishRef = useRef(false);
  // 下ブラスト KO シネマティックの立ち上がり検出 (DOWN-KO-CINE)。
  const prevDownKoRef = useRef(false);
  // 腹ブレイクの破砕演出の立ち上がり検出 (KR-1)。
  const prevBellyBreakRef = useRef(false);
  // 下ブラスト KO シネマティックの表示だけのスロー (DOWN-KO-CINE-SLOW):
  // 0.6 秒間だけ表示時刻を 0.35 倍に遅らせ、終わった後に 1.5 倍で遅れを戻す。
  // downKoSlowOffsetRef は蓄積した表示遅れ (秒)。シミュレーションは止めない。
  const downKoSlowRef = useRef(0);
  const downKoSlowOffsetRef = useRef(0);
  const prevRespawnRef = useRef(0);
  const respawnCamRef = useRef(0);
  // 復帰台の降下トラッキング (V-RP1): platformT が 0 → >0 になった瞬間の時刻を
  // ファイターごとに記録する。描画側はここから降下オフセットを計算する。
  const platformDescRef = useRef<{ [id: number]: number }>({});
  const prevPlatformTRef = useRef<{ [id: number]: number }>({});
  const lastRenderRef = useRef<number | null>(null);
  // PERF (重さ対策 2026-12-07): 描画解像度の FPS 連動 自動スケール。
  // G-LOWPOWER (2026-12-08 Team G): 手動の軽量モードはローカル・オンライン共通
  // (localStorage キー xcord-fighter-low-power)。オンラインのポーズメニューにも
  // トグルを置き、対戦中でも切り替えられる (旧: FighterGame のポーズメニューでしか
  // 設定できず、オンライン専用プレイヤーには設定手段が無かった)。
  const qualityRef = useRef<FighterQualityScaler | null>(null);
  const [lowPower, setLowPower] = useState<boolean>(() => loadFighterLowPower());
  const lowPowerRef = useRef(lowPower);
  useEffect(() => { lowPowerRef.current = lowPower; qualityRef.current?.setForcedLow(lowPower); }, [lowPower]);
  // パリィスロー (C13): サーバは slowmoT を立てないため、表示を 0.25 秒凍結する。
  const displayRef = useRef<MatchState | null>(null);
  // O-FPS1: スナップショット間補間 (30Hz → 60fps相当)。前回・今回の
  // スナップショット＋到着時刻を保持し、描画は表示遅延 K (P0-F。既定74ms)
  // だけ遅らせた時刻で線形補間する。
  const prevSnapRef = useRef<{ state: MatchState; tick: number; at: number } | null>(null);
  const currSnapRef = useRef<{ state: MatchState; tick: number; at: number } | null>(null);
  // P0-F: サーバーからの表示遅延 K (ms)。fighter:delay / fighter:netstats で更新。
  // 既定 74ms (= D=4F の場合)。
  const displayDelayRef = useRef(74);
  // O-PREDICT: クライアント予測（オンライン神改善ラウンドA班・2026-11-25）。
  // 自分のキャラだけローカルで即シミュレーションし、描画時に置き換える。
  // 予測は既定 ON。?predict=0 で OFF（OFF時は従来動作と同一）。
  const predictInputsRef = useRef<PredictInputRecord[]>([]);
  const predictBaseRef = useRef<{ state: MatchState; tick: number } | null>(null);
  const predictStateRef = useRef<{ state: MatchState; tick: number; at: number } | null>(null);
  const predictRttRef = useRef(0);
  const predictEnabledRef = useRef(true);
  const predictStatsRef = useRef({ ticks: 0, merged: 0, skipped: 0 });
  const parryFreezeRef = useRef(0);
  // N-FFA-UI: 3〜4人乱闘でも使えるよう 4 人分で持つ (2 人のときは先頭 2 要素だけ使う)。
  const prevParryRef = useRef<number[]>([0, 0, 0, 0]);
  // ヒット表示 (オンラインはヒットイベントがないためダメージ変化から作る)。
  const popRef = useRef<{ x: number; y: number; text: string; life: number; big: boolean }[]>([]);
  const sparkRef = useRef<{ x: number; y: number; life: number; max: number; big: boolean; effect?: HitEffect; deadly?: boolean; angleRad?: number }[]>([]);
  const prevDamageRef = useRef<number[]>([0, 0, 0, 0]);
  // KO 演出 (ストック変化から作る)。maxStocks は失った分を ○ で出すため。
  const koSplashRef = useRef<{ x: number; y: number; life: number; max: number; final: boolean; dirX: number; dirY: number; color: string }[]>([]);
  const ringRef = useRef<{ x: number; y: number; life: number; max: number }[]>([]);
  const flashRef = useRef(0);
  // 着地の土ぼこり・メテオ着地・KO 演出用の状態 (描画のみ。エンジンには触らない)。
  const dustRef = useRef<DustPuff[]>([]);
  const landPrevRef = useRef([
    { grounded: true, vy: 0, vx: 0, facing: 1, attackKind: null as string | null, tumble: 0, hitstun: 0, runDustT: 0 },
    { grounded: true, vy: 0, vx: 0, facing: 1, attackKind: null as string | null, tumble: 0, hitstun: 0, runDustT: 0 },
    { grounded: true, vy: 0, vx: 0, facing: 1, attackKind: null as string | null, tumble: 0, hitstun: 0, runDustT: 0 },
    { grounded: true, vy: 0, vx: 0, facing: 1, attackKind: null as string | null, tumble: 0, hitstun: 0, runDustT: 0 },
  ]);
  const meteorRef = useRef<(number | null)[]>([null, null, null, null]);
  // 崖つかみパーティクル用の前フレームの ledge 状態 (V-B2)。
  const prevLedgeRef = useRef<boolean[]>([false, false, false, false]);
  // V-2106-9: 崖つかみ制限超過の接近検出用の前フレーム状態。
  const prevLedgeDeniedRef = useRef<boolean[]>([false, false, false, false]);
  const koBurstRef = useRef<{ loser: number; seq: number; at: number } | null>(null);
  const prevStocksRef = useRef<number[]>([3, 3, 3, 3]);
  // サウンド用の前フレームのファイター状態 (ジャンプ/着地/回避/つかみ/必殺の立ち上がり検出)。
  const prevSoundTrackRef = useRef<(FighterSoundTrack | null)[]>([null, null, null, null]);
  // カウントダウン / GO の音用の前回表示 (onState で見る)。
  const prevCountdownRef = useRef<string | null>(null);
  const prevGoRef = useRef(false);
  // V-2911-NEW213: サドンデス開始の立ち上がり検出 + バナー用タイマー。
  const prevSuddenDeathRef = useRef(false);
  const sdBannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sdGoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // V-2911-NEW213: サドンデスバナーを消し、タイマーを止める (試合リセット・
  // ロビー復帰・リプレイ開始時の共通処理)。
  const clearSuddenDeathBanner = () => {
    if (sdBannerTimerRef.current) { clearTimeout(sdBannerTimerRef.current); sdBannerTimerRef.current = null; }
    if (sdGoTimerRef.current) { clearTimeout(sdGoTimerRef.current); sdGoTimerRef.current = null; }
    prevSuddenDeathRef.current = false;
    setSdBanner(false);
    setSdGoFlash(false);
  };
  // R-1706-NEW2: 観客の反応の帳簿 (onState のスナップショット差分で見る。
  // エンジンの drainEvents と同じ条件。サドンデス中は無音)。
  const crowdOnlineRef = useRef({
    init: false,
    lastCrowdAt: -1e9,
    ledgePrev: [false, false, false, false],
    launched: [false, false, false, false],
    prevDamage: [0, 0, 0, 0],
    highDmgAt: [-1e9, -1e9, -1e9, -1e9],
    behind: [false, false, false, false],
    behindAt: [-1e9, -1e9, -1e9, -1e9],
    prevStocks: [3, 3, 3, 3],
  });
  // セレクト画面のカーソル音用の前回ホバー (onMouseEnter で見る)。
  const lastHoverCharRef = useRef<CharacterId | null>(null);
  const maxStocksRef = useRef(3);
  const stocksInitRef = useRef(false);
  const autoJoinedRef = useRef(false);
  const phaseRef = useRef<Phase>("lobby");
  phaseRef.current = phase;
  // D-REC1: 対戦中の切断フラグ（再接続時の再参加のきっかけ）。
  const disconnectedInFightRef = useRef(false);
  // onStart/onEnd はマウント時に1度だけ登録されるため、コールバック内では
  // state ではなく ref 経由で最新の値を読む (phaseRef と同じ方式)。
  const mySlotRef = useRef<number | null>(null);
  mySlotRef.current = mySlot;
  const opponentIdRef = useRef<string | null>(null);
  // N-TAG-FFA: 対戦相手の slot → userId (fighter:start の opponents から。FFA のタグ記録用)。
  const opponentsRef = useRef<Map<number, string>>(new Map());
  // N-TAG-ECON: 試合報酬のゴールド付与は 1 試合 1 回だけ (matchId でガード)。
  const goldGrantedRef = useRef<string | null>(null);
  // N-REPLAY-ONL: オンラインリプレイの記録 (スナップショットを 6 ティックごとにサンプリング)。
  const replayFramesRef = useRef<OnlineReplayFrame[]>([]);
  const replayMatchRef = useRef<OnlineReplayMeta | null>(null);
  const [onlineReplays, setOnlineReplays] = useState<OnlineReplayEntry[]>([]);
  const [onlineReplay, setOnlineReplay] = useState<OnlineReplayEntry | null>(null);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [replayT, setReplayT] = useState(0);
  const [replaySpeed, setReplaySpeed] = useState(1);
  // N-REPLAY-ONL2: サーバーから取得した入力ペア (2人対戦のみ記録)。
  // 今はダウンロードで保存するだけだが、将来の入力データ再生 (再生は
  // 入力データからエンジンを進める) のために state にも保持する。
  // N-REPLAY-ONL2-2: 入力ペア (2人 {a, b, n} / 3人以上 {inputs, n})。
  // ローカルの FighterReplayFrame ({i1, i2, n}) とは別物 (入力オブジェクトの形)。
  const [replayInputFrames, setReplayInputFrames] = useState<InputReplayFrame[] | null>(null);
  // N-REPLAY-ONL2-2: 入力リプレイの試合設定 (サーバーから取得。v2 JSON の config)。
  const replayConfigRef = useRef<FighterReplayConfig | null>(null);
  // N-REPLAY-ONL2: 入力ペアが 5000件で打ち切られたかどうか。
  const [replayTruncated, setReplayTruncated] = useState(false);
  // N-REPLAY-ONL2: 入力データのダウンロード中 (二重押し防止)。
  const [downloadingReplayInputs, setDownloadingReplayInputs] = useState(false);
  // N-REPLAY-ONL2-2: 入力リプレイの再生プレイヤー (1F単位の入力再生)。
  const inputReplayRef = useRef<InputReplayPlayer | null>(null);
  const inputReplayTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const inputReplayReturnRef = useRef<Phase>("lobby");
  const inputReplayFileRef = useRef<HTMLInputElement | null>(null);
  const [inputReplayUi, setInputReplayUi] = useState<{ tick: number; totalTicks: number; playing: boolean; speed: number; error: string | null; title: string } | null>(null);
  // N-2306-NEW6: リプレイ再生中のカメラ (ズーム・パン)。描画側は ref を読む。
  const [replayCam, setReplayCam] = useState<ReplayCamera>(() => createReplayCamera());
  const replayCamRef = useRef<ReplayCamera>(createReplayCamera());
  // N-REPLAY-ONL2-2: 共有リプレイの一覧・アップロード状態。
  const [sharedReplays, setSharedReplays] = useState<FighterSharedReplayEntry[] | null>(null);
  const [sharedReplayOpenId, setSharedReplayOpenId] = useState("");
  const [uploadingReplay, setUploadingReplay] = useState(false);
  const [uploadedReplayId, setUploadedReplayId] = useState<string | null>(null);
  // N-BGM2-2: アリーナ式レディアップの待機表示 (コード対戦のみ)。
  const [readyWait, setReadyWait] = useState<FighterReadyWaitInfo | null>(null);
  const [readyWaitNow, setReadyWaitNow] = useState(0);
  // VS画面の読み込み待ち (Team B・2026-11-27): fighter:start を受けたら即 fight
  // には入らず、VS画面で選択キャラのフレーム読み込みを待つ。
  const [vsInfo, setVsInfo] = useState<{ players: FighterVsPlayer[]; stageName: string; quickplay: boolean } | null>(null);
  const [vsProgress, setVsProgress] = useState<FighterVsLoadProgress>({ myLoaded: 0, myTotal: 0, myMissing: 0, oppLoaded: 0, oppTotal: 0, oppMissing: 0, oppKnown: false });
  const [vsMyReady, setVsMyReady] = useState(false);
  const [vsOppReady, setVsOppReady] = useState<boolean | null>(null);
  const vsGateRef = useRef<FighterVsGate | null>(null);
  const vsCharsRef = useRef<Set<string>>(new Set());
  const vsMySlotRef = useRef<number | null>(null);
  // NEW24: 自分のキャラと、相手キャラの判明状況 (スロット単位。同キャラ選択でも
  // 数え間違えないよう charId ではなくスロットで持つ)。
  const vsMyCharRef = useRef<CharacterId | null>(null);
  const vsOppKnownSlotsRef = useRef<Set<number>>(new Set());
  const vsOppTotalRef = useRef(0);
  // N-WARN-TIMING2: 利用停止ゲートの照会結果 (ロビー表示用。サーバーは
  // 6秒に1回までなので、照会はロビー表示時と手動更新時のみ)。
  const [gateInfo, setGateInfo] = useState<{ blocked: boolean; warning: boolean; warningText: string | null; suspendedUntil: number | null; suspendReason: string | null; disconnects: number; griefs: number } | null>(null);
  const rematchStateRef = useRef<"idle" | "waiting" | "prompt">("idle");
  rematchStateRef.current = rematchState;
  // P0-2: 結果の記録は1試合1回だけ (fighter:end が重複しても二重記録しない)。
  const reportedRef = useRef(false);
  // V-T1c: 通算 KO 数の記録は 1 試合 1 回だけ。
  const koStarsRecordedRef = useRef(false);

  const resetToLobby = () => {
    // VS画面の読み込み待ちも破棄する (タイマーを止める)。
    cancelVsGate();
    // N-ARENA: 観戦中なら観戦解除 (fighter:unspectate) も送る。
    leaveSpectate();
    leaveMatch();
    setPhase("lobby");
    // N-ARENA: 観戦・専用部屋の表示状態も捨てる。
    setSpectating(false);
    setSpecSnapshot(null);
    setSpecCount(0);
    setArenaInfo(null);
    setArenaRules(null);
    setArenaUpdate(null);
    setIsArenaHost(false);
    // N-0706-NEW7/NEW8: アリーナのボイスとランダム観戦の状態も捨てる
    // (ボイスの leave は leaveMatch / leaveSpectate から fighterNet 側で送られる)。
    leaveArenaVoiceUi();
    setSpecReplayId(null);
    setSpecPlayers([]);
    setSpecPredicted(null);
    setSpecPredictedSecond(null);
    setSpecResult(null);
    specFinishSentRef.current = false;
    setSpecNoReplay(false);
    specBaseRef.current = null;
    setMatchCode("");
    setMatchUrl("");
    setMySlot(null);
    setOpponentName("");
    setEndInfo(null);
    setDetailStats(null);
    setError(null);
    setHud(null);
    setCountdownNum(null);
    setGoFlash(false);
    clearSuddenDeathBanner();
    stateRef.current = null;
    // O-FPS1: 補間用のスナップショットも捨てる。
    prevSnapRef.current = null;
    currSnapRef.current = null;
    setInviteQuery("");
    setInviteResults([]);
    setInviteSent(null);
    setOpponentLeft(false);
    setSmashTags(loadSmashTags());
    setRematchState("idle");
    setRematchFrom("");
    // R-P1-2/R-P1-6: 再表示フラグとリマッチ期限も消す。
    setResultRedisplay(false);
    clearRematchDeadline();
    // P1-3: 結果画面のピックフロー状態も初期化する。
    resetPickFlowResult();
    setOpponentReconnecting(false);
    // V-2417-NEW1: ポーズ状態も消す (要求中のタイムアウトも止める)。
    if (pauseTimeoutRef.current) { clearTimeout(pauseTimeoutRef.current); pauseTimeoutRef.current = null; }
    setPauseInfo(null);
    setPauseMenuTab("main");
    setPauseCam({ zoom: 1, dx: 0, dy: 0 });
    setPauseQuitArmed(false);
    setPauseRemainSec(null);
    setMatchPausing(null);
    setSyncStalled(false);
    setRoomClosedReason(null);
    opponentIdRef.current = null;
    // N-TAG-FFA / N-TAG-ECON / N-REPLAY-ONL: 対戦相手・ゴールド付与ガード・リプレイ記録も消す。
    opponentsRef.current = new Map();
    goldGrantedRef.current = null;
    replayFramesRef.current = [];
    replayMatchRef.current = null;
    setOnlineReplay(null);
    setReplayPlaying(false);
    reportedRef.current = false;
    // P0-B/P0-F/P0-H: 回線統計・表示遅延・ペナルティ表示も初期化する。
    setNet(null);
    setPenalty(null);
    displayDelayRef.current = 74;
    // P1-1: クイックプレイの待機表示も消し、変わったレートを取り直す。
    setQpStatus(null);
    fetchMyRatings().then((r) => { setMyRatings(r.ratings); setRosterGsp(r.rosterGsp); }).catch(() => {});
  };

  // F-ENTRY: タイトル画面へ戻る (GamesHub 側の共有タイトルへ。アンマウントで
  // state は消えるため setPhase 等の追加リセットは不要だが、サーバー側に残る
  // 参加状態だけは resetToLobby() で先に片付ける)。
  const handleBackToTitle = () => {
    if (!onBackToTitle) return;
    playOnlineSfx("back");
    // QP 待機中は resetToLobby() だけでは fighter:quickplay-cancel が送られ
    // ない (leaveMatch は matchId が無いと何も送らない) ため、明示的に外れる。
    // emit は即送られるので ack を待たずに進む (ソケットはモジュール持ちで
    // アンマウント後も生きる)。
    if (qpStatus) void cancelQuickplay().catch(() => {});
    resetToLobby();
    onBackToTitle();
  };

  // P1-3: 結果画面のピックフロー状態だけを初期化する (ロビーのステージ希望は
  // 残す。試合開始・ロビー復帰・リマッチ不成立・相手退出で呼ぶ)。
  const resetPickFlowResult = () => {
    setCounterPickStage(null);
    setChangeCharOpen(false);
    // charId は ref 経由で読む (ソケットイベントの初回クロージャからも呼ばれるため)。
    setChangeCharId(charIdRef.current);
    setRematchPickStage(null);
    setRematchChangeChar(false);
    setRematchRequestChar(null);
    setWaitingChangeChar(null);
    pendingRematchOptsRef.current = null;
  };

  // R-P1-6: リマッチの受付期限を設定する (endInfo.rematchExpiresAt が基準)。
  // 期限が無ければ終了から180秒で代用する (旧サーバーとの互換)。
  // ref に期限を残し、残り秒数は結果画面の 1 秒タイマーが更新する。
  const setRematchDeadline = (expiresAt?: number) => {
    const d = typeof expiresAt === "number" && expiresAt > 0 ? expiresAt : Date.now() + 180 * 1000;
    rematchDeadlineRef.current = d;
    setRematchExpired(false);
    setRematchRemainSec(Math.max(0, Math.ceil((d - Date.now()) / 1000)));
  };
  // R-P1-6: リマッチの受付期限をクリアする (ロビー復帰・新規試合開始時)。
  const clearRematchDeadline = () => {
    rematchDeadlineRef.current = null;
    setRematchRemainSec(null);
    setRematchExpired(false);
  };
  // ---- VS画面の読み込み待ちゲート (Team B・2026-11-27) ----
  // fighter:start を受けたら即 fight には入らず、VS画面で選択キャラの
  // フレーム読み込みを待つ。自分の読み込み完了を fighter:ready に載せて
  // サーバーへ送り、サーバーの ready-wait (コード対戦のみ・15秒) が全員の
  // 準備完了か期限切れで fighter:ready-done を送るのを待つ。両方がそろわ
  // なければ上限時間で進む (VS画面に閉じ込めない)。
  // NEW24 (Team 2・2026-11-27): クイックプレイでも相手キャラの読み込み完了を
  // 待つ (waitOppLoad)。相手キャラが不明な間は進まず、最初のスナップショットで
  // 判明してからそのキャラの読み込みが終わるまで待つ。上限時間 (8秒) は残す。
  // マウント時の effect のクロージャからも呼ぶため、ここでは ref・安定した
  // setter・モジュール関数だけを使う。
  const cancelVsGate = () => {
    vsGateRef.current?.cancel();
    vsGateRef.current = null;
    vsCharsRef.current = new Set();
    vsMySlotRef.current = null;
    vsMyCharRef.current = null;
    vsOppKnownSlotsRef.current = new Set();
    vsOppTotalRef.current = 0;
    setVsInfo(null);
    setVsMyReady(false);
    setVsOppReady(null);
    setVsProgress({ myLoaded: 0, myTotal: 0, myMissing: 0, oppLoaded: 0, oppTotal: 0, oppMissing: 0, oppKnown: false });
  };
  // getFighterFrameLoadState の戻り値に Team 1 が追加する missing を読むための
  // 型。ローダー側が未対応の間は missing は undefined → 0 扱い。
  type VsLoadState = { loaded: number; total: number; done: boolean; missing?: number };
  const vsLoadStateOf = (chars: string[]): VsLoadState =>
    getFighterFrameLoadState(chars) as VsLoadState;
  // 自分・相手の進捗を分けて集計する (NEW24)。相手キャラが未判明の間は相手側は
  // 0 / 0 のまま (画面では「?」表示)。
  const refreshVsProgress = () => {
    const myChar = vsMyCharRef.current;
    const all = [...vsCharsRef.current];
    const oppChars = all.filter((c) => c !== myChar);
    const my = myChar ? vsLoadStateOf([myChar]) : { loaded: 0, total: 0, missing: 0 };
    const opp = oppChars.length ? vsLoadStateOf(oppChars) : { loaded: 0, total: 0, missing: 0 };
    setVsProgress({
      myLoaded: my.loaded,
      myTotal: my.total,
      myMissing: my.missing ?? 0,
      oppLoaded: opp.loaded,
      oppTotal: opp.total,
      oppMissing: opp.missing ?? 0,
      oppKnown: vsOppTotalRef.current > 0 && vsOppKnownSlotsRef.current.size >= vsOppTotalRef.current,
    });
  };
  // 読み込みバッチの完了時に呼ぶ。待ち対象の全キャラが done のときだけ
  // ゲートへ完了を伝える (相手キャラが後から判明した場合はそちらも待つ)。
  const onVsLoadSettled = () => {
    refreshVsProgress();
    if (getFighterFrameLoadState([...vsCharsRef.current]).done) {
      vsGateRef.current?.markLoaded();
      // 相手キャラが全員判明していれば、相手側の読み込み完了もゲートへ伝える
      // (クイックプレイの waitOppLoad 用。コード対戦はサーバー側の
      // ready-done が相手の準備を保証するため、ここで伝えても害はない)。
      if (vsOppTotalRef.current > 0 && vsOppKnownSlotsRef.current.size >= vsOppTotalRef.current) {
        vsGateRef.current?.markOppLoaded();
      }
    }
  };
  const startVsGate = (info: FighterStartInfo) => {
    cancelVsGate();
    const mySlot = info.you;
    vsMySlotRef.current = mySlot;
    const myChar = charIdRef.current;
    const oppEntries = (info.opponents ?? []).filter((o) => o.slot !== mySlot);
    const players: FighterVsPlayer[] = [
      { slot: mySlot, name: null, charId: myChar, colorIndex: myColorRef.current, isMe: true },
      ...oppEntries.map((o) => ({
        slot: o.slot,
        name: o.name ?? null,
        // fighter:start の opponents には charId が無い場合がある (そのときは
        // 最初のスナップショットで判明したら追加で読む)。
        charId: (o.charId ?? null) as CharacterId | null,
        colorIndex: Array.isArray(info.colors) ? (info.colors[o.slot - 1] ?? 0) : 0,
        isMe: false,
      })),
    ];
    // 1v1 で opponents が空のとき (クイックプレイ) は相手名だけの枠を作る。
    if (players.length < 2) {
      const oppSlot = mySlot === 1 ? 2 : 1;
      players.push({
        slot: oppSlot,
        name: info.opponentName || null,
        charId: null,
        colorIndex: Array.isArray(info.colors) ? (info.colors[oppSlot - 1] ?? 0) : 0,
        isMe: false,
      });
    }
    const stageName = getStageCached(info.stageId)?.name ?? "";
    const quickplay = info.quickplay === true;
    const stageId = info.stageId ?? "";
    setVsInfo({ players, stageName, quickplay });
    setVsMyReady(false);
    setVsOppReady(null);
    const chars = players
      .map((p) => p.charId)
      .filter((c): c is CharacterId => c != null);
    vsCharsRef.current = new Set(chars);
    // NEW24: 自分のキャラと相手キャラの判明状況を覚える。fighter:start 時点で
    // 相手キャラが不明な場合は空のまま (最初のスナップショットで補う)。
    vsMyCharRef.current = myChar;
    vsOppTotalRef.current = players.filter((p) => !p.isMe).length;
    vsOppKnownSlotsRef.current = new Set(
      players.filter((p) => !p.isMe && p.charId != null).map((p) => p.slot),
    );
    refreshVsProgress();
    const gate = new FighterVsGate({
      // コード対戦だけサーバー側の ready-wait ゲートがある。クイックプレイは
      // サーバーが fighter:start と同時に始めるため、自分の読み込み完了で進む。
      // NEW24: ただしクイックプレイでも相手キャラの読み込み完了を待つ
      // (waitOppLoad)。相手キャラが不明な間は進まず、スナップショットで判明
      // してからそのキャラの読み込みが終わるまで待つ。上限時間 (8秒) は
      // バックストップとして残す (判明しない・読み込みが終わらない場合も進む)。
      serverGate: !quickplay,
      waitOppLoad: quickplay,
      timeoutMs: quickplay ? 8000 : 20000,
      // VS画面の最低表示時間 (Team A の VS_MIN_MS=2500 と同じ約2〜3秒)。
      // 両方の準備が早くそろっても VS画面が一瞬で消えないようにする。
      minMs: 2500,
      onReadyToSend: () => {
        setVsMyReady(true);
        // 自分のフレーム読み込み完了の合図は既存の fighter:ready に載せる
        // (新規イベントは作らない。サーバーは ready-wait / ready-done で集計する)。
        sendFighterReady();
      },
      onEnter: () => {
        // VS中に試合が終わった・ロビーへ戻った場合は進まない。
        if (phaseRef.current !== "vs") return;
        vsGateRef.current = null;
        setVsInfo(null);
        setError(null);
        setPhase("fight");
        // V-0906-NEW7: ステージ曲を試合開始時に反映する (決まったステージに選んだ曲があれば流す)。
        applyStageMusic(stageId);
        // V-RTF2: 本家の試合開始は 3・2・1・GO! のみで「READY TO FIGHT!」の文字は出ない。
        // O-BGM: マッチング成立・試合開始の通知 (控えめなビープ + トースト)。
        if (quickplay) {
          showOnlineToast("マッチングしました！対戦開始");
          fighterOnlineBeep(880, 0.12);
          fighterOnlineBeep(1174, 0.12, 0.14);
        } else {
          showOnlineToast("対戦開始！");
          fighterOnlineBeep(880, 0.12);
        }
      },
    });
    vsGateRef.current = gate;
    // 描画側のキャッシュも同時に温める (既存 preload。VS画面の表示中に進む)。
    for (const c of chars) preloadFighterFrames(c);
    gate.start();
    // ローダーのデコード済みコマをゲーム側キャッシュへ渡す (二度読み防止)。
    registerFighterFrameSink(sinkFighterFrame);
    void loadFighterFramesForChars(chars, () => refreshVsProgress()).then(() => {
      onVsLoadSettled();
    });
  };

  // R-P1-2: 参加応答を画面に反映する。終了済みの試合 (over) なら結果画面を出し直す
  // (fighter:end を取り逃していた場合も、ここで結果画面が出る)。
  // 開始前なら待機画面、対戦中なら試合画面にする。
  const applyJoinResult = (res: FighterAck) => {
    if (!res.ok || !res.matchId) return false;
    setMatchCode(res.matchId);
    setMatchUrl(`${window.location.origin}/games?fighter=${res.matchId}`);
    setMySlot(typeof res.you === "number" ? res.you : getMySlot());
    if (res.over && res.endInfo) {
      setEndInfo(res.endInfo);
      setRematchDeadline(res.endInfo.rematchExpiresAt);
      setResultRedisplay(true);
      setPhase("result");
    } else {
      // 再参加は進行中の試合への復帰のため VS画面は出さない (試合に遅れて入るため。
      // フレームはスナップショット毎の既存 preload でバックグラウンド読み込みする)。
      setPhase(res.started ? "fight" : "waiting");
      // N-BGM2-2: 再参加・復帰で対戦画面に入ったときも到着をサーバーへ知らせる
      // (開始時不在の時間を放置判定から除く)。
      if (res.started) sendFighterReady();
    }
    return true;
  };

  // N-ARENA: 観戦スナップショット (fighter:spec-state, 約12.5Hz) を既存の
  // 描画経路へ流し込む。補間はしない (最新スナップショットをそのまま描く)。
  // 土台は createLocalMatch で作ったローカル MatchState で、毎回位置・向き・
  // %・ストックだけを上書きする。スナップショットに攻撃・姿勢の情報が無い
  // ため、キャラは立ちポーズで描かれる (攻撃モーションは再現できない)。
  // HUD はスナップショットから直接作る (全員の %・ストック・タイマー)。
  const applySpecSnapshot = (snap: FighterSpectatorSnapshot) => {
    if (!snap || !Array.isArray(snap.fighters) || snap.fighters.length === 0) return;
    setSpecSnapshot(snap);
    const validChar = (id: string): CharacterId =>
      (CHARACTER_LIST as { id: string }[]).some((c) => c.id === id) ? (id as CharacterId) : "mario";
    const rules = arenaRulesRef.current;
    const stage = rules?.stageId ?? STAGES[0].id;
    const stocks = Math.max(1, ...snap.fighters.map((f) => f.stocks), rules?.stocks ?? 3);
    let base = specBaseRef.current;
    const needRebuild =
      !base ||
      base.fighters.length !== snap.fighters.length ||
      base.stageId !== stage ||
      snap.fighters.some((f, i) => base && base.fighters[i] && base.fighters[i].charId !== validChar(f.charId));
    if (needRebuild) {
      if (snap.fighters.length >= 3) {
        base = createLocalMatch({
          stageId: stage,
          players: snap.fighters.map((f) => ({ name: f.name, charId: validChar(f.charId) })),
          stocks,
          timeLimit: rules?.timeLimit ?? 0,
        });
      } else {
        base = createLocalMatch({
          stageId: stage,
          p1Name: snap.fighters[0]?.name ?? "プレイヤー1",
          p1Char: validChar(snap.fighters[0]?.charId ?? "mario"),
          p2Name: snap.fighters[1]?.name ?? "プレイヤー2",
          p2Char: validChar(snap.fighters[1]?.charId ?? "mario"),
          stocks,
          timeLimit: rules?.timeLimit ?? 0,
        });
      }
      specBaseRef.current = base;
    }
    for (const sf of snap.fighters) {
      const f = base.fighters[sf.slot - 1];
      if (!f) continue;
      f.x = sf.x;
      f.y = sf.y;
      f.facing = sf.facing === -1 ? -1 : 1;
      f.damage = sf.pct;
      f.stocks = sf.stocks;
      f.name = sf.name;
      f.charId = validChar(sf.charId);
    }
    base.time = snap.timeLeft;
    base.frame = snap.tick;
    base.over = snap.over;
    base.winner = snap.over ? snap.winner : null;
    base.countdown = 0;
    base.goTimer = 0;
    stateRef.current = base;
    // N-ARENA: 補間なし (前回スナップショットを捨て、最新だけを描く)。
    prevSnapRef.current = null;
    currSnapRef.current = { state: base, tick: snap.tick, at: performance.now() };
    for (const sf of snap.fighters) {
      preloadFighterFrames(validChar(sf.charId));
      loadFighterRender(validChar(sf.charId));
    }
    setCountdownNum(null);
    setGoFlash(false);
    clearSuddenDeathBanner();
    const mkHudPlayer = (sf: FighterSpectatorFighter): FighterHudPlayer => ({
      name: sf.name, damage: sf.pct, hp: 0, stocks: sf.stocks,
      steve: null, wing: null, rob: null, mac: null, joker: null,
      charId: validChar(sf.charId), kos: 0, koCount: 0, dealt: 0, taken: 0, sd: 0,
      // S-2911-NEW154: spec-state に KO数・自滅数が無いためポイントは算出不可 (0 のまま)。
      points: 0,
      attacksThrown: 0, attacksHit: 0, maxHitDealt: 0, groundTime: 0, airTime: 0,
      rage: false, eyeGlow: false, parryGlint: false, nearHud: false,
      fsMeter: 0, fsTriggerT: 0, fsStandby: false, fsUsed: 0, swimTime: 0, itemsGrabbed: 0, transformTime: 0, teamAttacks: 0, team: -1,
      totalHeal: 0, peakDamage: sf.pct, maxLaunchDist: 0, longestNoAttack: 0, lastAttackAt: 0,
      everDamaged: sf.pct > 0,
    });
    const players = snap.fighters.map(mkHudPlayer);
    setHud({
      p1: players[0], p2: players[1] ?? players[0], players,
      fsMeterOn: false, teamMode: false,
      // S-2911-NEW154: タイム戦 (部屋のルール経由。spec-state には載らない)。
      timeBattle: rules?.timeBattle ?? false,
      jokerFsDirect: false, staminaHp: 0,
      time: snap.timeLeft, fightTime: 0,
      // V-2911-NEW219: 観戦も残り時間で統一 (サーバーは制限時間なしで null を送る)。
      // snap にサドンデス情報はないため false (観戦者の "SD" 表示は未対応)。
      timeLeft: snap.timeLeft ?? null, suddenDeath: false,
      over: snap.over, timeoutWin: false,
      lastKoDamage: 0, lastKoSlot: -1, ko: null,
    });
    // N-ARENA: 試合終了・リマッチ後の遷移。N-2506-NEW-A (0706) の修正で
    // 観戦者も fighter:end を受け取るようになったため、spec-state の
    // over/winner による結果表示は予備の経路として残す (どちらか一方でも
    // 結果が出る冗長な形。サーバー班は決着時の最終 spec-state 送信も実装中)。
    // リマッチは同じ matchId のため、観戦ルームに残ったまま次の試合の
    // spec-state が届き、over=false で自動的に試合画面へ戻る。
    if (snap.over) {
      if (phaseRef.current === "fight") {
        setEndInfo({ matchId: snap.matchId, winner: snap.winner ?? 0, reason: snap.winner === 0 ? "timeout" : "ko" });
        setResultRedisplay(false);
        setRematchDeadline(undefined);
        setPhase("result");
        setSyncStalled(false);
      }
    } else if (phaseRef.current === "result") {
      setEndInfo(null);
      setRematchState("idle");
      setRematchFrom("");
      setPhase("fight");
    } else if (phaseRef.current !== "fight") {
      setPhase("fight");
    }
  };

  // D-REC1: 再接続後の試合への再参加（最大3回・2秒間隔で再試行）。
  // 従来は再接続しても fighter:join を送らず、サーバーの10秒猶予が
  // 切れて「disconnect」で試合が終わっていた（何回も落ちる主因）。
  // 試合が無くなっていた場合（サーバー再起動など）はエラーを出してロビーへ戻る。
  const rejoinAfterReconnect = async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (phaseRef.current !== "fight") return;
      const code = getMatchId();
      let res: FighterAck | null = null;
      if (code) {
        res = await joinMatch(code, charIdRef.current, undefined, myColorRef.current);
      } else {
        // モジュール状態が消えていた場合は recover で試合を探す。
        const rec = await recoverMatch();
        if (!rec.ok || !rec.matchId) break;
        res = await joinMatch(rec.matchId, charIdRef.current, undefined, myColorRef.current);
      }
      if (res && res.ok && res.matchId) {
        setError(null);
        applyJoinResult(res);
        return;
      }
      if (attempt < 2) await new Promise((r) => setTimeout(r, 2000));
    }
    if (phaseRef.current !== "fight") return;
    setError("サーバーとの接続が切れ、試合に復帰できませんでした。");
    resetToLobby();
  };

  // O-NEW94: 送るステージ希望リスト (第1希望は stageId)。第2・第3希望は
  // 廃止のため常に [stageId] だけ。コード対戦の作成・参加で使う。
  // クイックプレイには送らない (handleQuickplay は [] を渡す)。
  const stageWishes = buildStageWishes(stageId, []);
  // P1-3: ステージ選択は第1希望の変更。
  const pickStage = (id: string) => {
    setStageId(id);
  };

  // ソケット接続状態 + サーバーからのイベント登録。
  useEffect(() => {
    // N-BGM2: この画面が表示中であることを fighterNet に知らせる。
    // RealtimeConnector のグローバルな「対戦が見つかった」バナーは、この画面が
    // 表示中のときは黙る (画面側が試合開始を処理するため)。
    setFighterScreenActive(true);
    // O-COOP: 協力プレイの 2人目のキー配置を読む (FighterGame と同じ設定)。
    try { coopKeyMapRef.current = loadFighterKeyConfig().p2; } catch { coopKeyMapRef.current = null; }
    // N-BGM2: 画面を開いたときに、離席中に届いた「対戦が見つかった」バナーを
    // 消す (画面を開いた = マッチング画面にいるので、バナーは不要)。
    dismissBanner("fighter-match-found");
    // N-WARN-TIMING2: 利用停止ゲートを照会してロビーに表示する (サーバーは
    // 6秒に1回まで)。失敗時は保存済みのペナルティ表示を残す。
    queryPenaltyGate().then((g) => {
      if (g.ok) setGateInfo({ blocked: g.blocked === true, warning: g.warning === true, warningText: g.warningText ?? null, suspendedUntil: g.suspendedUntil ?? null, suspendReason: g.suspendReason ?? null, disconnects: g.disconnects ?? 0, griefs: g.griefs ?? 0 });
    }).catch(() => {});
    setNetdbg(new URLSearchParams(window.location.search).get("netdbg") === "1");
    // O-PREDICT: ?predict=0 でクライアント予測を切る（既定 ON）。
    predictEnabledRef.current = new URLSearchParams(window.location.search).get("predict") !== "0";
    // N-TAG-ECON: ゴールド残高を読み込む。
    setGold(loadFighterGold());
    // N-WARN-TIMING: 前回保存した切断ペナルティをロビー表示時に復元する
    // (期限切れなら消す)。サーバー側のゲート状態はここでは分からないため、
    // 保存値の表示のみ (最新の状態は対戦開始時の応答で更新される)。
    try {
      const raw = window.localStorage.getItem("xcord:fighter:penalty");
      if (raw) {
        const saved = JSON.parse(raw) as { warning?: string; suspendedUntil?: number; grief?: boolean };
        if (saved && typeof saved.suspendedUntil === "number" && saved.suspendedUntil > Date.now()) setPenalty(saved);
        else window.localStorage.removeItem("xcord:fighter:penalty");
      }
    } catch { /* ignore */ }
    // N-REPLAY-ONL: 保存済みのオンラインリプレイ一覧を読み込む。
    setOnlineReplays(loadOnlineReplays());
    const socket = getSocket();
    // D-REC1: 再接続したら対戦中の試合へ再参加する（切断中に
    // フラグが立っていた場合のみ。初回接続時は何もしない）。
    const onConnect = () => {
      setConnected(true);
      setAuthFailed(false);
      if (disconnectedInFightRef.current) {
        disconnectedInFightRef.current = false;
        void rejoinAfterReconnect();
      }
    };
    const onDisconnect = () => {
      setConnected(false);
      if (phaseRef.current === "fight") disconnectedInFightRef.current = true;
    };
    // 196O: サーバーからの接続拒否を聞く。JWT期限切れ・セッション失効だと
    // io.use が "unauthorized" で拒否し、クライアントは無言で再接続ループに
    // 入る (従来は誰も connect_error を聞かず「再接続中…」のままだった)。
    const onConnectError = (err: Error) => {
      if (err && /unauthorized/i.test(err.message || "")) setAuthFailed(true);
    };
    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("connect_error", onConnectError);
    setConnected(socket.connected);
    // 196O: 死んだソケットの自動復帰。手動 disconnect() (auth:expired 時の
    // RealtimeConnector など) の後は socket.io の自動再接続が止まり、
    // active=false のまま二度と繋がらない (キルチェーン)。この画面を開いて
    // いる間は 5 秒ごとに確認し、再接続ループが止まっていたら繋ぎ直す。
    // ネットワーク切断中の自動再試行 (active=true) は邪魔しない。
    const tryRecoverSocket = () => {
      const s = getSocket();
      if (s.connected || s.active) return;
      reconnectSocket();
    };
    tryRecoverSocket();
    const recoverTimer = setInterval(tryRecoverSocket, 5000);
    onState((snap) => {
      const state = snap.state;
      // O-FPS1/P0-C: 補間用の前回・今回スナップショットを更新する
      // (tick = サーバーの simTick、at = 受信時刻)。
      prevSnapRef.current = currSnapRef.current;
      currSnapRef.current = snap;
      stateRef.current = state;
      // O-PREDICT: 新スナップショットで予測を再ベースし、記録済み入力で
      // 現在推定ティックまで再シミュレーションする（ロールバック再現）。
      if (predictEnabledRef.current && mySlotRef.current != null) {
        const myIdx = mySlotRef.current - 1;
        const nowMs = performance.now();
        const est = estimatePredictTick(snap.tick, snap.at, nowMs, predictRttRef.current);
        const sim = simulatePredicted(state, myIdx, predictInputsRef.current, snap.tick, est);
        predictBaseRef.current = { state, tick: snap.tick };
        predictStateRef.current = { state: sim.state, tick: snap.tick + sim.ticks, at: nowMs };
        predictStatsRef.current.ticks = Math.max(0, Math.round(est - snap.tick));
      }
      // N-REPLAY-ONL: リプレイ用のスナップショット記録 (6 ティックごとに 1 回)。
      // 試合中のみ記録し、フレーム数は 3600 (約 3 分) で打ち切る。
      if (replayMatchRef.current && !state.over && state.frame % 6 === 0 && replayFramesRef.current.length < 3600) {
        replayFramesRef.current.push({
          t: state.fightTime,
          p: state.fighters.map((f) => [Math.round(f.x + f.w / 2), Math.round(f.y + f.h / 2), Math.round(f.damage * 10) / 10, f.stocks, f.grounded] as [number, number, number, number, boolean]),
        });
        // N-REPLAY-ONL: リプレイのメタ情報のキャラをスナップショットで補正する
        // (fighter:start の opponents には charId が無い場合があるため)。
        if (replayFramesRef.current.length === 1) {
          replayMatchRef.current.chars = state.fighters.map((f) => ({ slot: f.id, charId: f.charId, name: f.name }));
        }
      }
      // カウントダウン表示 (138: countdownDisplay で FighterGame と同じしきい値)。
      // 表示する数字が変わるときだけ更新する。
      const cd = countdownDisplay(state.countdown, state.goTimer);
      const n = cd === "GO!" ? null : cd;
      const go = cd === "GO!";
      setCountdownNum((prev) => (prev === n ? prev : n));
      setGoFlash((prev) => (prev === go ? prev : go));
      // O-SFX: カウントダウン (3・2・1 が変わる瞬間) と GO の音。
      if (n !== prevCountdownRef.current) {
        prevCountdownRef.current = n;
        if (n !== null) playOnlineSfx("countdown");
      }
      if (go && !prevGoRef.current) {
        playOnlineSfx("go");
        // R-1706-NEW2: GO! 直後の歓声 (サドンデス再開には go が立たないが、念のためガード)。
        if (!state.suddenDeath) playOnlineSfx("crowd-cheer");
      }
      prevGoRef.current = go;
      // V-2911-NEW213: サドンデス開始バナー (本家 SmashWiki「Sudden Death」:
      // "Sudden Death" の文字が画面に出てアナウンスが入った後、"GO!" が出る。
      // Ultimate では全て大文字の炎の赤文字)。エンジンはサドンデス開始時に
      // countdown をリセットしないため、ここで立ち上がりを検出する。バナー
      // 1.6 秒の後に GO! 0.8 秒 + "go" の音 (ローカルと同じ順序)。
      if (state.suddenDeath && !prevSuddenDeathRef.current) {
        if (sdBannerTimerRef.current) clearTimeout(sdBannerTimerRef.current);
        if (sdGoTimerRef.current) clearTimeout(sdGoTimerRef.current);
        setSdBanner(true);
        setSdGoFlash(false);
        sdBannerTimerRef.current = setTimeout(() => {
          setSdBanner(false);
          setSdGoFlash(true);
          playOnlineSfx("go");
          sdGoTimerRef.current = setTimeout(() => setSdGoFlash(false), 800);
        }, 1600);
      }
      prevSuddenDeathRef.current = state.suddenDeath;
      // R-1706-NEW2: 観客の反応 (スナップショット差分で見る。エンジンの
      // drainEvents と同じ条件。サドンデス中は無音。KO 時の歓声は試合終了時の
      // 既存処理のまま)。
      {
        const cb = crowdOnlineRef.current;
        // 初回スナップショットは前回値を初期化するだけ (ストック数・% の
        // 初期値が試合設定と違う場合の誤検出を防ぐ)。
        if (!cb.init) {
          cb.init = true;
          for (let i = 0; i < state.fighters.length; i++) {
            cb.prevDamage[i] = Math.round(state.fighters[i].damage);
            cb.prevStocks[i] = state.fighters[i].stocks;
            cb.ledgePrev[i] = state.fighters[i].ledge != null;
          }
        }
        const t = state.fightTime;
        const live = !state.over && state.countdown <= 0 && !state.suddenDeath;
        const cdOk = (): boolean => t - cb.lastCrowdAt >= 6;
        const plats = state.platforms;
        const main = plats != null && plats.length > 0 ? (plats.find((p) => !p.oneWay) ?? plats[0]) : null;
        // このスナップショット間のダメージ増分・ストック減 (多人数ヒット判定用)。
        const dmgDelta: number[] = [];
        const stockLost: boolean[] = [];
        for (let i = 0; i < state.fighters.length; i++) {
          const f = state.fighters[i];
          dmgDelta[i] = Math.round(f.damage) - (cb.prevDamage[i] ?? 0);
          stockLost[i] = f.stocks < (cb.prevStocks[i] ?? f.stocks);
        }
        for (let i = 0; i < state.fighters.length; i++) {
          const f = state.fighters[i];
          // 崖際への生還のどよめき: 吹っ飛ばされて場外に出た後、崖をつかんだ瞬間。
          if (main != null) {
            const cx = f.x + f.w / 2;
            const offstage = cx < main.x - 10 || cx > main.x + main.w + 10 || f.y > main.y + 120;
            if (!f.grounded && offstage && (f.launchSpeed > 0 || f.hitstun > 0)) cb.launched[i] = true;
            if (f.grounded || f.respawn > 0) cb.launched[i] = false;
          }
          const ledgeNow = f.ledge != null;
          if (ledgeNow && !cb.ledgePrev[i]) {
            if (cb.launched[i] === true && !f.isCpu && live && cdOk()) {
              playOnlineSfx("crowd-gasp");
              cb.lastCrowdAt = t;
            }
            cb.launched[i] = false;
          }
          cb.ledgePrev[i] = ledgeNow;
          // 高ダメージ到達の歓声: 蓄積%が 100% を上回った瞬間 (1人あたり 20 秒)。
          const prevDmg = cb.prevDamage[i] ?? 0;
          const dmgNow = Math.round(f.damage);
          if (live && !f.isCpu && f.stocks > 0 && f.respawn <= 0 && prevDmg < 100 && dmgNow >= 100 && t - (cb.highDmgAt[i] ?? -1e9) >= 20 && cdOk()) {
            playOnlineSfx("crowd-cheer");
            cb.lastCrowdAt = t;
            cb.highDmgAt[i] = t;
          }
          cb.prevDamage[i] = dmgNow;
          cb.prevStocks[i] = f.stocks;
        }
        // 複数人への強力な攻撃の大歓声: このスナップショット間に同じ攻撃者から
        // 2人以上がダメージを受けた (合計 15% 以上)、または同じ攻撃者によって
        // 2人以上のストックが減った (自滅は除く)。
        if (live) {
          let big = false;
          const multi: { attacker: number; victims: number[]; dmg: number }[] = [];
          for (let i = 0; i < state.fighters.length; i++) {
            const f = state.fighters[i];
            const atk = f.lastHitBy;
            if (dmgDelta[i] <= 0 || atk == null || atk === f.id) continue;
            let g: { attacker: number; victims: number[]; dmg: number } | undefined;
            for (const m of multi) if (m.attacker === atk) { g = m; break; }
            if (!g) { g = { attacker: atk, victims: [], dmg: 0 }; multi.push(g); }
            if (g.victims.indexOf(i) === -1) g.victims.push(i);
            g.dmg += dmgDelta[i];
          }
          const koByAttacker: number[] = [];
          for (let i = 0; i < state.fighters.length; i++) {
            const f = state.fighters[i];
            const atk = f.lastHitBy;
            if (stockLost[i] && atk != null && atk !== f.id) koByAttacker[atk] = (koByAttacker[atk] ?? 0) + 1;
          }
          for (const g of multi) {
            const attacker = state.fighters[g.attacker - 1];
            if (!attacker || attacker.isCpu) continue;
            if ((g.victims.length >= 2 && g.dmg >= 15) || (koByAttacker[g.attacker] ?? 0) >= 2) { big = true; break; }
          }
          if (!big) {
            for (let atk = 1; atk < koByAttacker.length; atk++) {
              if ((koByAttacker[atk] ?? 0) < 2) continue;
              const attacker = state.fighters[atk - 1];
              if (!attacker || attacker.isCpu) continue;
              big = true;
              break;
            }
          }
          if (big && cdOk()) {
            playOnlineSfx("crowd-big");
            cb.lastCrowdAt = t;
          }
        }
        // 大きく遅れている時の歓声: 首位よりストック2以上、またはKO数3以上遅れた瞬間。
        if (live) {
          let maxStocks = 0;
          let maxKos = 0;
          for (const f of state.fighters) {
            if (f.stocks <= 0) continue;
            if (f.stocks > maxStocks) maxStocks = f.stocks;
            if (f.kos > maxKos) maxKos = f.kos;
          }
          for (let i = 0; i < state.fighters.length; i++) {
            const f = state.fighters[i];
            const isBehind = f.stocks > 0 && (maxStocks - f.stocks >= 2 || maxKos - f.kos >= 3);
            if (isBehind && !cb.behind[i] && !f.isCpu && t - (cb.behindAt[i] ?? -1e9) >= 30 && cdOk()) {
              playOnlineSfx("crowd-cheer");
              cb.lastCrowdAt = t;
              cb.behindAt[i] = t;
            }
            cb.behind[i] = isBehind;
          }
        }
      }
      // フレーム絵の manifest 先読み (138: 選んだキャラのよく使う技だけ。2回目以降はキャッシュ)。
      // N-FFA-UI: 3〜4人乱闘でも全員のフレーム絵を先読みする。
      for (const f of state.fighters) preloadFighterFrames(f.charId);
      // VS画面の読み込み待ち (Team B): 最初のスナップショットで相手のキャラが
      // 判明する (fighter:start の opponents には charId が無い場合がある)。
      // 判明したら VS画面の表示を更新し、そのキャラのフレームも待ちの対象に加える。
      // 自分の名前もスナップショットから補う (fighter:start には自分の表示名が無い)。
      if (phaseRef.current === "vs" && vsGateRef.current) {
        const mySlot = vsMySlotRef.current;
        let added = false;
        for (const f of state.fighters) {
          if (f.id === mySlot) {
            setVsInfo((prev) => (prev ? { ...prev, players: prev.players.map((p) => (p.slot === f.id ? { ...p, name: f.name ?? p.name } : p)) } : prev));
            continue;
          }
          // NEW24: スナップショットで姿が見えた相手スロットは判明扱いにする
          // (同キャラ選択でもスロット単位で数える)。判明した相手キャラは
          // 下で待ち対象に加え、読み込みが終わるまでゲートは進まない。
          vsOppKnownSlotsRef.current.add(f.id);
          if (vsCharsRef.current.has(f.charId)) continue;
          vsCharsRef.current.add(f.charId);
          added = true;
          setVsInfo((prev) => (prev ? { ...prev, players: prev.players.map((p) => (p.slot === f.id ? { ...p, charId: f.charId, name: f.name ?? p.name } : p)) } : prev));
        }
        if (added) {
          const gate = vsGateRef.current;
          const newChars = [...vsCharsRef.current].filter((c): c is CharacterId => c.length > 0);
          gate.markLoading();
          for (const c of newChars) preloadFighterFrames(c);
          // ローダーのデコード済みコマをゲーム側キャッシュへ渡す (二度読み防止)。
          registerFighterFrameSink(sinkFighterFrame);
          void loadFighterFramesForChars(newChars, () => refreshVsProgress()).then(() => {
            onVsLoadSettled();
          });
        }
      }
      // P0-G: 対戦相手のレンダーを読み込む (自分の分は選択時に読み込み済み)。
      // loadFighterRender はキャッシュ済みなら即返るため、毎スナップショット
      // 呼んでも fetch は1回だけ。
      for (const f of state.fighters) loadFighterRender(f.charId);
      for (const f of state.fighters) { if (f.stocks > maxStocksRef.current) maxStocksRef.current = f.stocks; }
      const ex = engineExtra(state);
      // N-FFA-UI: 1 人分の HUD を作る。nearHud はメーターの側 (左/右) に
      // 誰か (全員) が重なっているかで判定する (2 人のとき従来通り)。
      const mkHudPlayer = (i: number): FighterHudPlayer => {
        const f = state.fighters[i];
        const side = i % 2 === 0 ? "left" : "right";
        return { name: f.name, damage: f.damage, hp: f.hp ?? 0, stocks: f.stocks, steve: steveHudData(f), wing: wingHudData(f), rob: robHudData(f), mac: macHudData(f), joker: jokerHudData(f), charId: f.charId, kos: f.kos, koCount: f.koCount, dealt: f.dealt, taken: f.taken, sd: ex.sds[i] ?? 0, points: f.kos - (ex.sds[i] ?? 0), attacksThrown: f.attacksThrown, attacksHit: f.attacksHit, maxHitDealt: f.maxHitDealt, groundTime: f.groundTime, airTime: f.airTime, rage: isRaging(f), eyeGlow: eyeGlowFor(f), parryGlint: f.parryFlash > 0, nearHud: state.fighters.some((g) => fighterBehindMeter(g, camRef.current, side)), fsMeter: f.fsMeter ?? 0, fsTriggerT: f.fsTriggerT ?? 0, fsStandby: (f as unknown as { fsStandby?: boolean }).fsStandby ?? false, fsUsed: f.fsUsed ?? 0, swimTime: f.swimTime ?? 0, itemsGrabbed: f.itemsGrabbed ?? 0, transformTime: f.transformTime ?? 0, teamAttacks: f.teamAttacks ?? 0, team: f.team ?? -1, totalHeal: f.totalHeal ?? 0, peakDamage: f.peakDamage ?? 0, maxLaunchDist: f.maxLaunchDist ?? 0, longestNoAttack: f.longestNoAttack ?? 0, lastAttackAt: f.lastAttackAt ?? 0, everDamaged: f.everDamaged ?? false };
      };
      const players = state.fighters.map((_, i) => mkHudPlayer(i));
      setHud((prev) => {
        const next = {
          // 結果詳細 (P1): kos/koCount/dealt/taken/fightTime を結果画面で使う。
          // fightTime は毎ティック変わるため変更検出には入れない (over の反転で最終値が入る)。
          // O-HP: 体力制の残り HP (hp) とルールの staminaHp。% 制では hp = 0・staminaHp = 0。
          // V-H25/V-H26/V-H21: レイジ・目の発光・メーター裏判定を HUD に載せる。
          // N-FFA-UI: HUD は全員分 (players) で作る。p1/p2 は 2 人表示の互換用に
          // players[0]/[1] と同じオブジェクトを入れる。
          p1: players[0],
          p2: players[1],
          players,
          fsMeterOn: state.fsMeterOn ?? false,
          teamMode: state.teamMode ?? false,
          // S-2911-NEW154: タイム戦 (サーバー state 経由。HUD のポイント表示用)。
          timeBattle: state.timeBattle ?? false,
          // V-2911-NEW196: 切りふだ直行フラグ (サーバー state 経由。B班の契約)。
          jokerFsDirect: (state as unknown as { jokerFsDirect?: boolean }).jokerFsDirect ?? false,

          staminaHp: state.staminaHp ?? 0,
          time: state.time, fightTime: state.fightTime,
          // V-2911-NEW219: 残り時間 (制限時間なしは null)。本家は制限時間なしで "--:--"。
          // 旧は経過時間 (state.time) を表示していた。サドンデスは "SD" 表示用。
          timeLeft: state.timeLimit > 0 ? Math.max(0, state.timeLimit - state.fightTime) : null,
          suddenDeath: state.suddenDeath ?? false,
          over: state.over, timeoutWin: state.timeoutWin, lastKoDamage: state.lastKoDamage ?? 0, lastKoSlot: state.lastKoSlot ?? -1,
          // 直近の KO (HUD の % バースト / 勝者の炎用。age は秒)。
          ko: koBurstRef.current
            ? { loser: koBurstRef.current.loser, seq: koBurstRef.current.seq, age: state.time - koBurstRef.current.at }
            : null,
        };
        // N-FFA-UI: 全員分の HUD を比較する (人数違いも再描画の対象)。
        const samePlayer = (a: FighterHudPlayer, b: FighterHudPlayer) =>
          a.name === b.name && a.charId === b.charId && a.damage === b.damage && a.hp === b.hp && a.stocks === b.stocks
          && a.kos === b.kos && a.koCount === b.koCount && a.sd === b.sd && a.dealt === b.dealt && a.taken === b.taken
          && a.attacksThrown === b.attacksThrown && a.attacksHit === b.attacksHit && a.maxHitDealt === b.maxHitDealt
          && a.groundTime === b.groundTime && a.airTime === b.airTime && a.rage === b.rage && a.eyeGlow === b.eyeGlow && a.parryGlint === b.parryGlint
          && a.nearHud === b.nearHud && a.fsMeter === b.fsMeter && a.fsTriggerT === b.fsTriggerT && a.team === b.team
          && a.totalHeal === b.totalHeal && a.peakDamage === b.peakDamage && a.maxLaunchDist === b.maxLaunchDist
          && a.longestNoAttack === b.longestNoAttack && a.lastAttackAt === b.lastAttackAt && a.everDamaged === b.everDamaged
          && a.swimTime === b.swimTime && a.itemsGrabbed === b.itemsGrabbed && a.transformTime === b.transformTime && a.teamAttacks === b.teamAttacks
          && sameHudData(a.steve ?? null, b.steve ?? null)
          && sameHudData(a.wing ?? null, b.wing ?? null)
          && sameHudData(a.rob ?? null, b.rob ?? null)
          && sameHudData(a.mac ?? null, b.mac ?? null)
          && sameHudData(a.joker ?? null, b.joker ?? null);
        if (prev && prev.players.length === next.players.length
          && next.players.every((pl, i) => samePlayer(prev.players[i], pl))
          && prev.staminaHp === next.staminaHp && prev.over === next.over
          && prev.lastKoDamage === next.lastKoDamage && prev.lastKoSlot === next.lastKoSlot
          && prev.timeoutWin === next.timeoutWin
          && (prev.ko?.seq ?? null) === (next.ko?.seq ?? null)
          && (prev.ko ? prev.ko.age < 1.2 : false) === (next.ko ? next.ko.age < 1.2 : false)
          && prev.fsMeterOn === next.fsMeterOn && prev.teamMode === next.teamMode && prev.jokerFsDirect === next.jokerFsDirect) return prev;
        return next;
      });
    });
    onStart((info: FighterStartInfo) => {
      // N-ARENA: 観戦者は fighter:start では試合に入らない (観戦ルームの
      // spec-state だけを追う。ここで入ると入力ループが回ってしまうため)。
      if (spectatingRef.current) return;
      setMySlot(info.you);
      // O-COOP: 協力プレイの試合かどうか (サーバーが fighter:start に coop +
      // coopSlot を載せる。サーバー対応前は送られてこないので、前の試合の
      // 協力状態が残らないよう毎回リセットする)。
      if (info.coop === true && typeof info.coopSlot === "number") {
        setCoopActive(true, info.coopSlot);
        coopActiveRef.current = true;
      } else {
        setCoopActive(false);
        coopActiveRef.current = false;
      }
      stageFormRef.current = info.stageForm === "omega" || info.stageForm === "battlefield" ? info.stageForm : "normal";
      // 196F: 相手のカラー番号を読む (colors は [1P, 2P] のカラー番号)。
      if (Array.isArray(info.colors)) oppColorRef.current = info.colors[info.you === 1 ? 1 : 0] ?? 0;
      // V-2417-NEW1: この試合のポーズルール (部屋主の設定)。旧サーバーは載せない
      // (載らない場合は直前の値を残す。リマッチは同じ部屋なので同じルール)。
      if (typeof info.pausing === "boolean") setMatchPausing(info.pausing);
      setOpponentName(info.opponentName);
      opponentIdRef.current = info.opponentId ?? null;
      // N-TAG-FFA: 対戦相手の slot → userId を覚える (FFA のタグ記録用)。
      opponentsRef.current = new Map((info.opponents ?? []).filter((o) => o.userId).map((o) => [o.slot, o.userId as string]));
      // N-TAG-ECON: 試合報酬のゴールド付与ガードをリセットする。
      goldGrantedRef.current = null;
      // N-REPLAY-ONL: リプレイ記録を開始する (試合開始時のメタ情報と空のフレーム列)。
      // 自分のキャラも含めて全スロット分を記録する。
      replayFramesRef.current = [];
      replayMatchRef.current = {
        matchId: info.matchId ?? "",
        stageId: info.stageId ?? "",
        chars: [
          { slot: info.you, charId: charIdRef.current, name: "自分" },
          ...(info.opponents ?? []).map((o) => ({ slot: o.slot, charId: (o.charId ?? "mario") as CharacterId, name: o.name ?? "" })),
        ],
        winner: 0,
        recordedAt: Date.now(),
      };
      setOnlineReplay(null);
      reportedRef.current = false;
      koStarsRecordedRef.current = false;
      // P0-B/P0-F: 新しい試合は回線統計・表示遅延を初期値に戻す
      // (netstats / fighter:delay が届くまで既定 74ms で描く)。
      setNet(null);
      displayDelayRef.current = 74;
      setOpponentLeft(false);
      setRematchState("idle");
      setRematchFrom("");
      // R-P1-2/R-P1-6: 新しい試合が始まったので再表示フラグと期限を消す。
      setResultRedisplay(false);
      clearRematchDeadline();
      // P1-3: 新しい試合が始まったので結果画面のピックフロー状態を初期化する。
      resetPickFlowResult();
      resetDetailStats(info.playerCount ?? 2); // V-T3b: 詳細スタッツを初期化 (S-NEW24: 人数分)。
      setLobbyPlayers(null); // N-FFA-UI: 試合開始でロビー表示を消す。
      setOpponentReconnecting(false);
      // V-2417-NEW1: 新しい試合 (リマッチ含む) ではポーズ状態を消す。
      setPauseInfo(null);
      setPauseMenuTab("main");
      setPauseCam({ zoom: 1, dx: 0, dy: 0 });
      setPauseQuitArmed(false);
      setPauseRemainSec(null);
      setSyncStalled(false); // RT-P1-8: 新しい試合では同期切れ表示を消す (保険。fighterNet.ts の resetTickEstimate も false を通知する)。
      camRef.current = { scale: 1.2, x: STAGE_W / 2, y: 340 };
      prevDamageRef.current = [0, 0, 0, 0];
      popRef.current = [];
      sparkRef.current = [];
      koSplashRef.current = [];
      ringRef.current = [];
      flashRef.current = 0;
      prevSpecialRef.current = false;
      prevFinishRef.current = false;
      prevDownKoRef.current = false;
      prevBellyBreakRef.current = false;
      downKoSlowRef.current = 0;
      downKoSlowOffsetRef.current = 0;
      prevRespawnRef.current = 0;
      respawnCamRef.current = 0;
      platformDescRef.current = {};
      prevPlatformTRef.current = {};
      parryFreezeRef.current = 0;
      prevParryRef.current = [0, 0, 0, 0];
      displayRef.current = null;
      dustRef.current = [];
      meteorRef.current = [null, null, null, null];
      prevLedgeRef.current = [false, false, false, false];
      prevLedgeDeniedRef.current = [false, false, false, false];
      koBurstRef.current = null;
      prevStocksRef.current = [3, 3, 3, 3];
      prevSoundTrackRef.current = [null, null, null, null];
      prevCountdownRef.current = null;
      prevGoRef.current = false;
      crowdOnlineRef.current = { init: false, lastCrowdAt: -1e9, ledgePrev: [false, false, false, false], launched: [false, false, false, false], prevDamage: [0, 0, 0, 0], highDmgAt: [-1e9, -1e9, -1e9, -1e9], behind: [false, false, false, false], behindAt: [-1e9, -1e9, -1e9, -1e9], prevStocks: [3, 3, 3, 3] };
      maxStocksRef.current = 3;
      stocksInitRef.current = false;
      setGoFlash(false);
      clearSuddenDeathBanner();
      // P1-1: クイックプレイで組んだ試合なら待機表示を消す。
      setQpStatus(null);
      tauntMsgIdxRef.current += 1; // V-2106-11: 試合ごとにアピール定型文 (試合開始時) を回転。
      // VS画面の読み込み待ち (Team B): 即 fight には入らず、VS画面で選択キャラの
      // フレーム読み込みを待つ。自分の読み込み完了を fighter:ready に載せて送り、
      // サーバーの ready-done (全員準備完了 or 15秒) か上限時間で試合画面へ進む。
      // ステージ曲・開始トーストは進むとき (ゲートの onEnter) に出す。
      // V-RTF2: 本家の試合開始は 3・2・1・GO! のみで「READY TO FIGHT!」の文字は出ない。
      // 掛け声表示は廃止 (セレクト画面のバナーも 2026-11-27 に削除済み)。
      setPhase("vs");
      startVsGate(info);
    });
    // N-FFA-UI: ロビーの参加者一覧 (誰かが参加したときに届く。待機中の表示用)。
    // 試合開始 (fighter:start) で消す。
    onLobby((info) => {
      setLobbyPlayers(info);
    });
    // N-ARENA: 観戦スナップショット (約12.5Hz)。観戦中の試合だけ描く。
    onSpecState((snap) => {
      if (!spectatingRef.current) return;
      // N-2306-NEW7: 観戦が始まった (待機が解けた)。
      setSpecPending(false);
      applySpecSnapshot(snap);
    });
    // N-ARENA: 観戦者の出入り (ロビーの観戦者一覧・観戦者数バッジの更新用)。
    // N-ARENA-MISMATCH: サーバーは spectators を {userId, name} の
    // オブジェクト配列で送るため、表示前に名前文字列へ正規化する
    // (そのまま .join("、") すると "[object Object]" になる)。
    onArenaUpdate((info) => {
      const spectatorNames = fighterSpectatorNames(info.spectators);
      setArenaUpdate({ ...info, spectators: spectatorNames });
      setSpecCount(info.spectatorCount);
      // N-2306-NEW1: ロビーの参加者一覧も arena-update で更新する
      // (ローテーションでリングが変わってもロビーが古いままにならないように)。
      setLobbyPlayers((prev) => (prev ? { ...prev, players: info.players, spectatorCount: info.spectatorCount, spectators: spectatorNames } : prev));
      // N-2306-NEW1/3/5: 待機列・ログ・ローテーション・タイプも更新する。
      if (info.waitingQueue) setArenaQueue(info.waitingQueue);
      if (info.arenaLog) setArenaLog(info.arenaLog);
      if (info.rotation) {
        setArenaRotation(info.rotation);
        setArenaRules((prev) => (prev ? { ...prev, rotation: info.rotation } : prev));
      }
      if (info.arenaType) {
        setArenaType(info.arenaType);
        setArenaRules((prev) => (prev ? { ...prev, arenaType: info.arenaType } : prev));
      }
      // N-0706-NEW6/NEW7: 部屋BGM・ボイス可否も更新する。
      if (info.bgm) {
        setArenaBgm(sanitizeArenaBgm(info.bgm));
        setArenaRules((prev) => (prev ? { ...prev, bgm: sanitizeArenaBgm(info.bgm) } : prev));
      }
      if (typeof info.voiceEnabled === "boolean") {
        setArenaVoiceEnabled(info.voiceEnabled);
        setArenaRules((prev) => (prev ? { ...prev, voiceEnabled: info.voiceEnabled } : prev));
      }
    });
    // N-ARENA: ホストに退出させられたらロビーへ戻す。
    onKicked(() => {
      resetToLobby();
      setError("ホストに退出させられました。");
    });
    // N-2515-NEW-A (0706): 利用停止中でアリーナ待機列から外されたら通知する
    // (昇格時のゲート再確認で外された本人宛て)。待機列表示を消し、停止期限が
    // あれば一緒に表示する。
    onArenaQueueBlocked((info: FighterArenaQueueBlockedInfo) => {
      setMyQueuePosition(null);
      const until = typeof info.suspendedUntil === "number" && info.suspendedUntil > 0
        ? `（利用停止期限：${new Date(info.suspendedUntil).toLocaleString("ja-JP")}）`
        : "";
      const reason = info.error === "suspended-grief" ? "迷惑行為による利用停止中のため" : "利用停止中のため";
      showOnlineToast(`${reason}アリーナ待機列から外されました${until}。`);
    });
    // N-0706-NEW4: 試合中のキックで試合が無効化されたら全員アリーナ待機へ戻す
    // (敗北・ペナルティ記録なし。ボイスはアリーナ単位のため参加したまま)。
    onArenaMatchVoided((info) => {
      stateRef.current = null;
      setHud(null);
      setCountdownNum(null);
      setGoFlash(false);
      clearSuddenDeathBanner();
      setEndInfo(null);
      setSyncStalled(false);
      setRematchState("idle");
      clearRematchDeadline();
      setPhase("waiting");
      showOnlineToast(`${info.kickedName ? `${info.kickedName} が` : ""}キックされたため試合が無効になりました。アリーナ待機へ戻ります。`);
    });
    // N-2306-NEW3: アリーナの定型文メッセージ (トースト + ログへ追加)。
    onArenaMessage((info: FighterArenaMessageInfo) => {
      showOnlineToast(`${info.name}: ${info.text}`);
      setArenaLog((prev) => [...prev.slice(-29), { at: info.at, kind: "message", text: info.text, name: info.name }]);
    });
    // N-2306-NEW1: ローテーションの結果 (待機列を更新。入った・抜けた本人へは
    // 直接の joined-ring / left-ring イベントが別途届くため、ここではトーストしない)。
    onArenaRotation((info: FighterArenaRotationInfo) => {
      setArenaQueue(info.queue);
    });
    // N-2306-NEW2: アリーナのルール変更 (ルール表示を更新)。
    onArenaRulesChanged((info: FighterArenaRulesChangedInfo) => {
      setArenaRules(info.rules);
      if (info.rules.rotation) setArenaRotation(info.rules.rotation);
      if (info.rules.arenaType) setArenaType(info.rules.arenaType);
      // N-0706-NEW6/NEW7: 部屋BGM・ボイス可否も更新する (ロビー曲の再生は
      // 待機中の effect が bgm の変化で切り替える)。
      if (info.rules.bgm) setArenaBgm(sanitizeArenaBgm(info.rules.bgm));
      if (typeof info.rules.voiceEnabled === "boolean") setArenaVoiceEnabled(info.rules.voiceEnabled);
      showOnlineToast(`${info.byName} がルールを変更しました`);
    });
    // N-2306-NEW8: 切断者の CPU 交代 / 復帰。
    onCpuTakeover((info: FighterCpuTakeoverInfo) => {
      showOnlineToast(`${info.name} が切断したため、CPU が代わりに操作します`);
    });
    onCpuReturn((info: FighterCpuTakeoverInfo) => {
      showOnlineToast(`${info.name} が戻りました`);
    });
    // N-0706-NEW7: アリーナボイスの参加者一覧・音声ストリームを受け取る
    // (参加者一覧は名前＋ミュート状態、ストリームは相手のマイク音声)。
    onArenaVoicePeers((peers) => {
      setArenaVoicePeers(peers);
    });
    onArenaVoiceStream(({ socketId, stream }) => {
      setArenaVoiceStreams((prev) => {
        if (!stream) return prev.filter((s) => s.socketId !== socketId);
        const idx = prev.findIndex((s) => s.socketId === socketId);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = { socketId, stream };
          return next;
        }
        return [...prev, { socketId, stream }];
      });
    });
    // N-2306-NEW1/4: ローテーションでリングに入った (観戦→対戦へ)。
    // 対戦者用の matchId / mySlot を引き継ぎ、自動でリマッチを申し込む
    // (次の試合が始まるようにする)。handleRematch は state を読むため、
    // ここでは requestRematch を直接呼ぶ (mount 時 effect のコールバックは
    // 初回レンダーの state を掴むため、ref と fighterNet 関数だけを使う)。
    onArenaJoinedRing((info: FighterArenaJoinedRingInfo) => {
      spectatingRef.current = false;
      setSpectating(false);
      setSpecPending(false);
      setMyQueuePosition(null);
      setMySlot(info.slot);
      adoptArenaMatch(info.matchId, info.slot);
      showOnlineToast("ローテーションでリングに入りました！");
      if (rematchStateRef.current === "idle") {
        setRematchState("waiting");
        requestRematch({}).then((res) => {
          if (res.ok) {
            rematchDeadlineRef.current = Date.now() + 180 * 1000;
            setRematchExpired(false);
            setRematchRemainSec(180);
          } else {
            setRematchState("idle");
          }
        }).catch(() => { setRematchState("idle"); });
      }
    });
    // N-2306-NEW1: ローテーションで待機列に移動した (リングから外れた)。
    // 結果画面に残るとリマッチボタンが押せてしまうため、ロビーへ戻す。
    onArenaLeftRing((info: FighterArenaLeftRingInfo) => {
      setMySlot(null);
      setMyQueuePosition(typeof info.position === "number" ? info.position : null);
      showOnlineToast("ローテーションで待機列に移動しました。次の試合をお待ちください。");
      setPhase("waiting");
    });
    // RT-P1-8: スナップショット途絶 (同期切れ) の開始・復帰。
    // 表示条件は描画側で絞る (phase === "fight" かつ相手の再接続待ちでないとき)。
    // fighterNet.ts は遷移時のみ1回だけ送るため、ここでの重複ガードは不要。
    onSyncStall((info: FighterSyncStallInfo) => {
      setSyncStalled(info.stalled);
    });
    // RT-P1-2: 待機中の部屋が閉じられた (作成者の離脱・5分掃除)。
    // ロビー画面に残り続けないよう、理由を表示してロビーへ戻す。
    onRoomClosed((info: FighterRoomClosedInfo) => {
      setRoomClosedReason(info.reason);
      setError(
        info.reason === "creator-left"
          ? "対戦の作成者が抜けたため、部屋が閉じられました。"
          : info.reason === "idle-timeout"
            ? "部屋が長時間使われなかったため、閉じられました。"
            : "部屋が閉じられました。",
      );
      resetToLobby();
    });
    // N-DESYNC: サーバーからのデシンク通知 (fighter:end の直前に届く)。
    onDesync(() => {
      showOnlineToast("通信のずれを検出しました。ノーコンテストで終了します。");
    });
    // N-DESYNC-RESYNC: サーバーからの再同期通知 (試合は続く)。即終了せず、
    // 権威ある最新スナップショットで合わせ直す。3 回失敗するとデシンクで終了する。
    onResync(() => {
      showOnlineToast("通信のずれを検出しました。再同期しています…");
    });
    onEnd((info: FighterEndInfo) => {
      // N-2506-NEW-A (0706): 観戦者も fighter:end で結果画面を出す
      // (fighterNet.ts が spectateMatchId でも受理するようになった)。
      // 観戦者は結果画面への遷移だけ行い、ゴールド付与・スマッシュタグ記録・
      // KOスター記録などの対戦者用副作用は実行しない。spec-state の over に
      // よる結果表示も残してあり、どちらか一方でも結果が出る冗長な形。
      if (spectatingRef.current) {
        setEndInfo(info);
        setPauseInfo(null);
        setPauseRemainSec(null);
        setResultRedisplay(false);
        setPhase("result");
        setSyncStalled(false);
        return;
      }
      setEndInfo(info);
      // V-2417-NEW1: 試合終了でポーズ状態も消す (終了と同時に再開通知は来ない)。
      setPauseInfo(null);
      setPauseRemainSec(null);
      // R-P1-2: 通常の終了は段階表示 (GAME! → 勝利ポーズ → パネル) で出す。
      setResultRedisplay(false);
      // R-P1-6: リマッチの受付期限をセットする。
      setRematchDeadline(info.rematchExpiresAt);
      setDetailStats({ grabs: [...DETAIL_STATS.grabs], throws: [...DETAIL_STATS.throws], edgeGrabs: [...DETAIL_STATS.edgeGrabs], projectiles: [...DETAIL_STATS.projectiles], groundAttacks: [...DETAIL_STATS.groundAttacks], airAttacks: [...DETAIL_STATS.airAttacks], smashAttacks: [...DETAIL_STATS.smashAttacks], maxLaunchSpeed: [...DETAIL_STATS.maxLaunchSpeed], maxLauncherSpeed: [...DETAIL_STATS.maxLauncherSpeed] });
      setPhase("result");
      setSyncStalled(false); // RT-P1-8: 試合終了で同期切れ表示を消す (スナップショットが止まるため。結果画面では出さない)。
      // ONL-NEW-13: スマッシュタグ (対戦相手の記録) を保存する。FFA では
      // 順位依存で記録する (勝者は全員、2位以下は倒した相手のみ)。
      recordSmashTag(info, getMySlot(), displayRef.current, opponentIdRef.current, { opponentIdsBySlot: opponentsRef.current, koEvents: displayRef.current?.koEvents });
      // N-TAG-ECON: 試合報酬のゴールドを残高に加算する (1 試合 1 回だけ)。
      const myId = replayMatchRef.current?.matchId ?? "";
      const dmEnd = displayRef.current;
      const mySlotNow = getMySlot();
      if (dmEnd && mySlotNow && myId && goldGrantedRef.current !== myId) {
        goldGrantedRef.current = myId;
        const me = dmEnd.fighters[mySlotNow - 1];
        if (me) {
          const earned = fighterGold(me.kos, info.winner === mySlotNow);
          const nextGold = loadFighterGold() + earned;
          saveFighterGold(nextGold);
          setGold(nextGold);
        }
      }
      // N-REPLAY-ONL: リプレイのメタ情報を確定する (勝者と記録時刻)。保存は
      // 結果画面の「リプレイを保存」ボタンで行う。
      if (replayMatchRef.current) {
        replayMatchRef.current.winner = info.winner;
        replayMatchRef.current.recordedAt = Date.now();
      }
      // P0-2: 結果の記録はサーバー側 (fighterEndMatch → GameResult) が正本で行う。
      // ここで reportGameResult を呼ぶと二重記録になるため呼ばない。
      reportedRef.current = true;
      // V-T1c: 前試合の KO 数を記録 (1試合1回。サーバー側の GameResult とは別物で二重記録にならない。本家の
      // KO スターはその試合で取ったストック数の tally のため、通算ではなく上書きする)。
      // displayRef の最終スナップショットから読む (fighter:end が最終スナップショットより
      // 先に届いた場合は最終 KO が 1 個少なく数えることがある)。
      if (!koStarsRecordedRef.current) {
        koStarsRecordedRef.current = true;
        const dm = displayRef.current;
        if (dm) {
          // N-FFA-UI: 前試合の KO 数は全員分記録する (FighterGame.tsx と同じ形)。
          setKoStars(recordMatchKoStars(dm.fighters.map((f) => ({ charId: f.charId, kos: f.kos }))));
        }
      }
      // O-BGM: 結果の通知 (控えめなビープ + トースト)。
      const my = getMySlot();
      if (info.winner === 0) {
        showOnlineToast(info.reason === "disconnect-both" || info.reason === "desync" ? "ノーコンテスト" : "引き分け");
      } else if (my && info.winner === my) {
        showOnlineToast("勝利！");
      } else {
        showOnlineToast("敗北…");
      }
      // O-SFX: 試合終了の音 (勝敗ビープの代わりに game-set。勝利時は観客の歓声も)。
      playOnlineSfx("game-set");
      // V-0906-NEW2: サドンデスで決着した試合は決着の瞬間もサドンデス中のため歓声は鳴らさない。
      if (my && info.winner === my && displayRef.current?.suddenDeath !== true) playOnlineSfx("crowd-cheer");
    });
    onRematchRequest((info) => {
      // N-ARENA: 観戦者にリマッチの承諾は要らない (観戦は自動で継続する)。
      if (spectatingRef.current) return;
      // 結果画面でのみ受け付ける。自分が既に申し込み済みなら、相手も
      // 申し込んだことになるので即承諾する (両者希望 = リマッチ確定)。
      if (phaseRef.current !== "result") return;
      if (rematchStateRef.current === "waiting") {
        // P1-3: 自分が申し込んだ条件 (カウンターピック・キャラ変更) を
        // 承諾にも載せる (相手の申し込みが通常リマッチでも、自分の申し込みの
        // 条件が残るようにする)。
        respondRematch(true, pendingRematchOptsRef.current ?? undefined).catch(() => {});
        return;
      }
      setRematchFrom(info.fromName || "相手");
      // P1-3: 相手の申し込みに付いていた条件を覚える (承諾時に使う)。
      setRematchPickStage(typeof info.stageId === "string" ? info.stageId : null);
      setRematchChangeChar(info.changeChar === true);
      setRematchRequestChar(
        typeof info.charId === "string" && (CHARACTER_LIST as { id: string }[]).some((c) => c.id === info.charId)
          ? (info.charId as CharacterId)
          : null
      );
      setChangeCharId(charIdRef.current);
      setRematchState("prompt");
    });
    onRematchDeclined((info) => {
      setRematchState("idle");
      // P1-3: 不成立なのでピックフロー状態も戻す。
      resetPickFlowResult();
      setError(`${info.fromName || "相手"}がリマッチを断りました。`);
    });
    onOpponentDisconnected(() => {
      if (phaseRef.current === "fight") setOpponentReconnecting(true);
    });
    onOpponentReconnected(() => {
      setOpponentReconnecting(false);
    });
    // V-2417-NEW1: ポーズ確定 / 再開 / 拒否 (サーバーからの共有状態)。
    // ポーズは両クライアント共通のシミュレーション停止: サーバーが simTick を
    // 止めるためスナップショットも止まり、描画は凍結する。再開はポーズした
    // 時点と同じティックから (サーバーが fighter:resumed { tick } で伝える)。
    onPaused((info: FighterPauseInfo) => {
      if (pauseTimeoutRef.current) { clearTimeout(pauseTimeoutRef.current); pauseTimeoutRef.current = null; }
      setPauseInfo({ by: info.by, tick: info.tick, untilMs: typeof info.untilMs === "number" ? info.untilMs : null, pausesLeft: typeof info.pausesLeft === "number" ? info.pausesLeft : null });
      setPauseMenuTab("main");
      setPauseQuitArmed(false);
      setPauseCam({ zoom: 1, dx: 0, dy: 0 });
      setPauseRemainSec(typeof info.untilMs === "number" ? Math.max(0, Math.ceil((info.untilMs - Date.now()) / 1000)) : null);
      playOnlineSfx("select");
    });
    onResumed((info: FighterResumeInfo) => {
      if (pauseTimeoutRef.current) { clearTimeout(pauseTimeoutRef.current); pauseTimeoutRef.current = null; }
      setPauseInfo(null);
      setPauseMenuTab("main");
      setPauseQuitArmed(false);
      setPauseRemainSec(null);
      playOnlineSfx("go");
      showOnlineToast(info.auto ? "ポーズ時間が上限に達したため自動で再開しました" : "対戦を再開しました");
    });
    onPauseRejected((info: FighterPauseRejectedInfo) => {
      if (pauseTimeoutRef.current) { clearTimeout(pauseTimeoutRef.current); pauseTimeoutRef.current = null; }
      const msg: Record<string, string> = {
        "final-smash": "切り札の発動中はポーズできません",
        "no-stocks": "ストックがないためポーズできません",
        "pausing-off": "この部屋ではポーズは禁止です",
        countdown: "カウントダウン中はポーズできません",
        limit: "ポーズの回数・時間の上限に達しました",
        "not-fighting": "対戦中ではないためポーズできません",
      };
      showOnlineToast(msg[info.reason] || "ポーズできませんでした");
    });
    // O-REM1: 試合終了後 (リマッチ待ち中) に相手が抜けたら、待ちを解除する。
    onOpponentLeft(() => {
      if (rematchStateRef.current === "waiting" || rematchStateRef.current === "prompt") {
        setOpponentLeft(true);
        setRematchState("idle");
        setRematchFrom("");
        // P1-3: ピックフロー状態も戻す。
        resetPickFlowResult();
        setError("相手が退出しました。");
      }
    });
    onError((msg) => setError(msg));
    // P1-1: クイックプレイの待機中通知・キュー外れ通知。
    onQuickplayStatus((info) => setQpStatus(info));
    onQuickplayRemoved((info) => {
      setQpStatus(null);
      setError(info.reason === "unstable" ? "接続が不安定なため、クイックプレイを抜けました。回線を確認してください。" : "クイックプレイを抜けました。");
    });
    // P1-1: ロビーの戦闘力表示用に自分のレート一覧を取る。
    fetchMyRatings().then((r) => { setMyRatings(r.ratings); setRosterGsp(r.rosterGsp); }).catch(() => {});
    // P0-B: サーバーからの回線統計 (2秒ごと)。HUD の RTT・遅延・品質に使う。
    // displayMs が付いていれば表示遅延 K も更新する。
    onNetStats((stats) => {
      setNet(stats);
      if (typeof stats.displayMs === "number" && stats.displayMs > 0) displayDelayRef.current = stats.displayMs;
      // O-PREDICT: 予測ホライズン用の RTT（自分のスロット分）。
      const slot = mySlotRef.current;
      predictRttRef.current = (slot != null ? stats.rtt[slot - 1] : undefined) ?? stats.rtt[0] ?? 0;
    });
    // P0-E/P0-F: 遅延フレーム D・表示遅延 K の変更。HUD の遅延表示も更新する。
    onDelay((info: FighterDelayInfo) => {
      displayDelayRef.current = info.displayMs;
      setNet((prev) => (prev
        ? { ...prev, delayFrames: info.delayFrames, displayMs: info.displayMs }
        : { rtt: [0, 0], delayFrames: info.delayFrames, displayMs: info.displayMs, drops: [0, 0] }));
    });
    return () => {
      // N-BGM2: ファイター画面を離れたので、グローバル通知を再開する。
      setFighterScreenActive(false);
      // O-COOP: 協力プレイも解除する (次の試合で fighter:start の coop 応答が無ければ無効のまま)。
      setCoopActive(false);
      coopActiveRef.current = false;
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("connect_error", onConnectError);
      clearInterval(recoverTimer);
      // O-BGM: トーストのタイマーを止める (アンマウント後の setState を防ぐ)。
      if (onlineToastTimerRef.current) clearTimeout(onlineToastTimerRef.current);
    };
  }, []);

  // N-BGM2-2: アリーナ式レディアップの通知登録 + タブ復帰時の到着通知。
  // fighter:ready-wait はコード対戦の開始直後に届く (サーバー未対応なら届かない)。
  // タブを離れて戻ってきたときも到着を送り直す (戻ってから放置判定の起点になる)。
  useEffect(() => {
    onFighterReadyWait((info) => {
      setReadyWait(info);
      setReadyWaitNow(Date.now());
      // VS画面の相手準備表示: 自分以外のスロットが全員準備完了かどうか。
      const me = getMySlot();
      setVsOppReady(info.ready.length > 0 && info.ready.every((r, i) => i + 1 === me || r));
    });
    onFighterReadyDone(() => {
      setReadyWait(null);
      setVsOppReady(true);
      // VS画面の待ちを解除する (自分の読み込み完了と両方そろえば試合画面へ)。
      vsGateRef.current?.markReleased();
    });
    const onVisible = () => {
      if (document.visibilityState === "visible" && phaseRef.current === "fight") sendFighterReady();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  // N-BGM2-2: レディアップ待機中の残り秒数を 0.5 秒ごとに更新する。
  useEffect(() => {
    if (!readyWait) return;
    const t = setInterval(() => setReadyWaitNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [readyWait]);

  // ?fighter=<code> での自動参加。タブ切り替えで再マウントされた場合は
  // 進行中の対戦に復帰する (fighterNet のモジュール状態が残っている)。
  useEffect(() => {
    if (autoJoinedRef.current) return;
    autoJoinedRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const code = (params.get("fighter") || "").trim().toUpperCase();
    const existing = getMatchId();
    if (code) {
      if (existing === code) return;
      setBusy(true);
      joinMatch(code, charId, undefined, myColor).then((res) => {
        setBusy(false);
        applyPenaltyAck(res);
        // R-P1-2: 終了済みの試合なら applyJoinResult が結果画面を出し直す。
        if (res.ok && res.matchId) applyJoinResult(res);
      });
      return;
    }
    if (existing) {
      // 復帰: サーバーが同一ユーザーとして再参加させる。
      // (復帰時はサーバー側が元のキャラクターを保持する。charId は無視される)
      setBusy(true);
      joinMatch(existing, charId, undefined, myColor).then((res) => {
        setBusy(false);
        applyPenaltyAck(res);
        if (res.ok && res.matchId) applyJoinResult(res);
        else leaveMatch();
      });
      return;
    }
    // R-P1-3: コードも既存の matchId もない場合 (リロードでモジュール状態が消えた)、
    // 自分が参加中の対戦を探す。見つかれば joinMatch で再参加する
    // (対戦中なら試合に復帰、終了済みなら結果画面の再表示)。
    // ロビーを離れた後 (ユーザーが操作した) は何もしない。
    setBusy(true);
    recoverMatch().then((res) => {
      if (phaseRef.current !== "lobby") { setBusy(false); return; }
      if (res.ok && res.matchId) {
        joinMatch(res.matchId, charId, undefined, myColor).then((res2) => {
          setBusy(false);
          applyPenaltyAck(res2);
          if (res2.ok && res2.matchId) applyJoinResult(res2);
          else leaveMatch();
        });
      } else {
        setBusy(false);
      }
    });
  }, []);

  // Canvas 描画ループ (最新スナップショットをそのまま描く)。
  useEffect(() => {
    // N-REPLAY-ONL2-2: リプレイ再生中 (スナップショット "replay"・入力 "input-replay")
    // もキャンバス描画ループを回す。従来は fight/result のときだけだったため、
    // スナップショット再生中はキャンバスが最後の対戦画面で止まっていた
    // (stateRef の更新が描画されなかった)。補間は currSnap.state === m の
    // ときだけ働くため、リプレイ状態 (別オブジェクト) には掛からない。
    if (phase !== "fight" && phase !== "result" && phase !== "replay" && phase !== "input-replay") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    // PERF (重さ対策 2026-12-07): 描画解像度は FPS 連動で自動調整する
    // (FighterQualityScaler。Game と同じ)。初期値は端末 DPR (上限 2)。
    if (!qualityRef.current) qualityRef.current = new FighterQualityScaler(
      Math.min(2, window.devicePixelRatio || 1),
      lowPowerRef.current,
    );
    const quality = qualityRef.current;
    canvas.width = Math.round(STAGE_W * quality.scale);
    canvas.height = Math.round(STAGE_H * quality.scale);
    ctx.setTransform(quality.scale, 0, 0, quality.scale, 0, 0);
    let raf = 0;

    // 3D 描画 (1フレーム。背景・足場・ファイターを WebGL ビルボードで描く)。
    // 成功したら true、失敗したら false (呼び出し側は 2D 描画に戻る)。
    // 2D はエフェクト (飛び道具・スティーブ・火花・土ぼこりなど) だけ残す。
    // 復帰台の降下オフセット (V-RP1): 復活直後 0.55 秒だけ台＋キャラが上空から降りる。
    // platformT が 0 になっても (降りた直後) 降下アニメは最後まで再生し、描画位置が
    // エンジン位置へ滑らかに収束する (スナップ防止)。2D・3D 両方で同じ値を使う。
    // nowS は呼び出し側の時刻 (ローカルは tRef.current、オンラインは m.time)。
    const platformDyFor = (f: MatchState["fighters"][number], nowS: number): number => {
      const start = platformDescRef.current[f.id];
      if (start == null) return 0;
      const age = nowS - start;
      if (age >= PLATFORM_DESCENT_S) return 0;
      return platformDescentDy(age);
    };

    const render3dFrame = (m: MatchState, camX: number, camY: number, camScale: number): boolean => {
      const glCanvas = glCanvasRef.current;
      if (!glCanvas) return false;
      let r = renderer3dRef.current;
      if (!r) {
        r = new FighterRenderer3D(glCanvas);
        renderer3dRef.current = r;
        if (!r.init()) return false;
      }
      if (!r.ready) return false;
      // 背景はステージ切替時と、0.1s 経過・カメラ移動時に描き直す (V-3D1)。
      // 2D と同じ drawStageBackdrop に現在時刻と現在カメラを渡すため、
      // 雲・鳥・星・オーロラのアニメと3層の視差が 3D でも動く。
      r.updateBackground(m.stageId, m.time, camX, camY, (c2, s2, t2, x2, y2) => drawStageBackdrop(c2, s2, t2, x2, y2, m.transformForm, m.acidY, buildStageBackdropInfo(m, stageFormRef.current)));
      r.setPlatforms(m.platforms);
      // DRAWP-T1: getBoundingClientRect を毎フレーム呼ばない。CSS サイズが
      // 変わったときだけ測り直す (clientWidth/Height はレイアウトが変わって
      // いなければ安い読み取り。1px 未満の誤差は無視する)。
      const cw = glCanvas.clientWidth;
      const ch = glCanvas.clientHeight;
      let rect = glRectCacheRef.current;
      if (!rect || Math.abs(rect.width - cw) > 1 || Math.abs(rect.height - ch) > 1) {
        const r2 = glCanvas.getBoundingClientRect();
        rect = { width: r2.width, height: r2.height };
        glRectCacheRef.current = rect;
      }
      if (rect.width > 0 && rect.height > 0) r.resize(rect.width, rect.height);
      const fighters: Fighter3DInput[] = [];
      for (const f of m.fighters) {
        // KO 演出中・撃墜済みのキャラは 3D でも描かない (V-KO3。2D の drawFighter
        // と同じ。旧仕様はスポーン位置に立ったまま描かれていた)。
        if (f.stocks <= 0 || f.respawn > 0) continue;
        const frameImg = fighterFrameFor(f);
        let img = frameImg?.img ?? null;
        // 196K: 試合中に公式レンダー (宣材写真) は使わない。フレーム絵が
        // 読み込み中の場合は待機フレーム (ほぼ常時読み込み済み) で代用し、3D を
        // 維持する。旧は false を返して 2D 全体にフォールバックし、フレームの
        // 読み込みのたびに 3D⇔2D が切り替わって画面が急に変わっていた (V-3D2)。
        if (!img || !img.complete || img.naturalWidth <= 0) {
          const idle = idleFrame(f.charId);
          img = idle?.img ?? null;
        }
        if (!img || !img.complete || img.naturalWidth <= 0) return false;
        // 復帰台の降下 (V-RP1): 2D と同じオフセットを 3D のキャラにも付ける。
        const dy = platformDyFor(f, m.time);
        fighters.push({
          charId: f.charId, x: f.x, y: f.y + dy, w: f.w, h: f.h, facing: f.facing,
          img, rage: isRaging(f), burySink: f.buried > 0 ? f.h * 0.72 : 0,
          // パレット色 (V-3D2): 2D と同じフィルタを 3D のテクスチャにも掛ける。
          // 色味・CGラウンド: キャラ別補正＋ステージ別リフトも同じく合成する。
          filter: gradeFilterCached(f.charId, m.stageId, colorFilterFor(f.charId, m.fighters.indexOf(f) === mySlotRef.current - 1 ? myColorRef.current : oppColorRef.current) || undefined, m.stageId === "village" ? villageTimeBandCached() : null),
          // ポーズ別高さ係数用 (196Z3 §1.2)。fighterFrameFor が選んだ絵の
          // フォルダ／技キー。img.src は base64 のため判別できないので UI 側で渡す。
          pose: fighterFramePoseFor(f) ?? undefined,
        });
      }
      return r.render({ x: camX, y: camY, scale: camScale }, fighters, m.time);
    };
    // KO スプラッシュと衝撃波リングを描く (カメラ座標系の中で呼ぶ)。
    const drawFx = () => {
      compactAlive(ringRef.current);
      for (const r of ringRef.current) {
        r.life -= 1;
        const p = 1 - r.life / r.max;
        ctx.save();
        ctx.globalAlpha = (1 - p) * 0.9;
        ctx.strokeStyle = "#ffd60a";
        ctx.lineWidth = 10 * (1 - p) + 2;
        ctx.beginPath();
        ctx.arc(r.x, r.y, 24 + p * 220, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    };

        // KO ブラスト (V-B1。画面固定。CAMERA §33 / C10: ワールド座標では見切れるため、
    // 画面座標に変換して描く。V-0106-NEW11: 発生位置はブラストライン上 (画面外) のまま置き、
    // はみ出し部分だけを描く)。本家 (SmashWiki「KO」) の「ポート色で KO 方向へ伸びる
    // 巨大ブラスト」を再現する。KO 文字・金リング・KO 時の画面白フラッシュは出さない
    // (Star / Screen KO の区別は drawKoKindOverlay が別に描く)。
    const drawKoSplashScreen = (scale: number, cx: number, cy: number) => {
      // §44 ハーネスはこの関数だけを抜き出すため、モジュール外の compactAlive が
      // ない環境では呼ばない（§42C の typeof ガードと同じ流儀）。
      if (typeof compactAlive === "function") compactAlive(koSplashRef.current);
      for (const s of koSplashRef.current) {
        s.life -= 1;
        const p = 1 - s.life / s.max;
        const pop = p < 0.18 ? 0.55 + (p / 0.18) * 0.75 : 1.3 - 0.3 * ((p - 0.18) / 0.82);
        const alpha = p > 0.7 ? Math.max(0, 1 - (p - 0.7) / 0.3) : 1;
        // V-0106-NEW11: 本家はブラストライン上 = 画面外で発生し、巨大なブラストが
        // 画面内にはみ出す (SmashWiki「Blast line」)。発生位置は画面外のまま置き、
        // クランプしない。はみ出し部分だけを描く (キャンバスが画面外を切り捨てる)。
        // ワールド座標 → 画面座標に変換する。
        const sx = (s.x - cx) * scale + STAGE_W / 2;
        const sy = (s.y - cy) * scale + STAGE_H / 2;
        // 発生位置から画面までの距離 (画面内なら 0)。光の半径に足して、
        // 画面内への食い込み量をクランプ前と同じに保つ。
        const over = Math.hypot(sx - Math.max(0, Math.min(STAGE_W, sx)), sy - Math.max(0, Math.min(STAGE_H, sy)));
        // 炎の付け根は画面境界との交点に置く (画面内に残るはみ出し部分)。
        const ex = Math.max(0, Math.min(STAGE_W, sx));
        const ey = Math.max(0, Math.min(STAGE_H, sy));
        const ang = Math.atan2(s.dirY, s.dirX);
        // ブラストの大きさ: 最終ストックの KO は少し大きく。進行とともに伸びる。
        const len = (s.final ? 330 : 260) * (0.5 + p * 0.5);
        const wid = s.final ? 120 : 92;
        // 外側の柔らかい光 (ポート色)。
        ctx.save();
        ctx.globalAlpha = alpha * 0.5 * (1 - p * 0.6);
        const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, (170 + over) * pop);
        glow.addColorStop(0, hexA(s.color, 0.85));
        glow.addColorStop(1, hexA(s.color, 0));
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(sx, sy, (170 + over) * pop, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        // KO 方向へ伸びる炎状のブラスト (白い芯 → ポート色へ)。
        // 付け根は画面境界との交点 (ex, ey) に置く。
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(ex, ey);
        ctx.rotate(ang);
        ctx.scale(pop, pop);
        const fg = ctx.createLinearGradient(0, 0, len, 0);
        fg.addColorStop(0, "#ffffff");
        fg.addColorStop(0.25, s.color);
        fg.addColorStop(1, hexA(s.color, 0.15));
        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.moveTo(0, -wid / 2);
        ctx.quadraticCurveTo(len * 0.45, -wid * 0.62, len, 0);
        ctx.quadraticCurveTo(len * 0.45, wid * 0.62, 0, wid / 2);
        ctx.closePath();
        ctx.fill();
        // 白い芯 (爆発の中心)。
        ctx.globalAlpha = alpha * (1 - p * 0.7);
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.ellipse(0, 0, wid * 0.42, wid * 0.3, 0, 0, Math.PI * 2);
        ctx.fill();
        // 方向へ散る筋 (ポート色)。
        ctx.globalAlpha = alpha * (1 - p) * 0.85;
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 5;
        for (const da of [-0.5, -0.18, 0.18, 0.5]) {
          const l2 = len * (0.75 - Math.abs(da) * 0.35);
          ctx.beginPath();
          ctx.moveTo(Math.cos(da) * wid * 0.3, Math.sin(da) * wid * 0.3);
          ctx.lineTo(Math.cos(da) * l2, Math.sin(da) * l2);
          ctx.stroke();
        }
        ctx.restore();
        // 本家の KO 爆発 (V-2706-NEW40: 「ふわぁぁん」の花火)。方向へ伸びる炎に加え、
        // 爆発点から全方向へ広がる星形の光条＋白い閃光＋飛び散る火花を描く。
        // 本家 (SmashWiki「KO」) の KO はブラストライン上で大きく爆発し、光が
        // 放射状に広がる。§44A ハーネスは rotate・createLinearGradient が各1回
        // であることを期待するため、ここでは rotate も線形グラデーションも使わず、
        // 三角関数で端点を計算する。角度・長さは (s.x, s.y) から決まる決定的な値
        // (再描画でぶれない)。
        const fwSeed = (((s.x * 0.731 + s.y * 0.517) % 1) + 1) % 1;
        const fwR = (170 + over) * (0.35 + p * 1.15);
        // 白い閃光 (発生直後に強く、すぐ消える)。
        if (p < 0.35) {
          ctx.save();
          ctx.globalAlpha = alpha * (1 - p / 0.35) * 0.9;
          const flash = ctx.createRadialGradient(sx, sy, 0, sx, sy, fwR * 0.7);
          flash.addColorStop(0, "rgba(255,255,255,0.95)");
          flash.addColorStop(1, "rgba(255,255,255,0)");
          ctx.fillStyle = flash;
          ctx.beginPath();
          ctx.arc(sx, sy, fwR * 0.7, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        // 放射状の光条 (12 本。白とポート色を交互に)。
        ctx.save();
        ctx.globalAlpha = alpha * (1 - p * 0.75);
        ctx.lineWidth = 6 * (1 - p * 0.5) + 1;
        for (let ri = 0; ri < 12; ri++) {
          const ra = fwSeed * Math.PI * 2 + (ri / 12) * Math.PI * 2;
          const rh = (((Math.sin(fwSeed * 91.7 + ri * 57.3) * 43758.5453) % 1) + 1) % 1;
          const rLen = fwR * (0.55 + rh * 0.45);
          const r0 = fwR * 0.12;
          ctx.strokeStyle = ri % 2 === 0 ? "#ffffff" : s.color;
          ctx.beginPath();
          ctx.moveTo(sx + Math.cos(ra) * r0, sy + Math.sin(ra) * r0);
          ctx.lineTo(sx + Math.cos(ra) * rLen, sy + Math.sin(ra) * rLen);
          ctx.stroke();
        }
        ctx.restore();
        // 飛び散る火花 (10 粒。黄金角で散らし、外へ広がりながら消える)。
        ctx.save();
        for (let si = 0; si < 10; si++) {
          const sa = fwSeed * Math.PI * 2 + si * 2.399963;
          const sh = (((Math.sin(fwSeed * 47.1 + si * 31.7) * 43758.5453) % 1) + 1) % 1;
          const sr = fwR * (0.25 + p * 0.9) * (0.6 + sh * 0.4);
          ctx.globalAlpha = alpha * (1 - p) * 0.9;
          ctx.fillStyle = si % 3 === 0 ? "#ffffff" : s.color;
          ctx.beginPath();
          ctx.arc(sx + Math.cos(sa) * sr, sy + Math.sin(sa) * sr, 4 * (1 - p * 0.6) + 1, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    };
    const render = (now: number) => {
      raf = requestAnimationFrame(render);
      // dt (実時間・秒)。カメラの平滑・減衰は dt ベース (C6)。
      const rawDtMs = lastRenderRef.current == null ? 16.7 : now - lastRenderRef.current;
      const dtS = lastRenderRef.current == null ? 0.016 : Math.min(0.05, Math.max(0, (now - lastRenderRef.current) / 1000));
      lastRenderRef.current = now;
      // PERF (重さ対策 2026-12-07): FPS を測り、重いときは描画解像度を段階的に下げる。
      // canvas のリサイズは ctx の状態を初期化するため、base transform を掛け直す。
      if (qualityRef.current?.update(rawDtMs)) {
        const qs = qualityRef.current.scale;
        canvas.width = Math.round(STAGE_W * qs);
        canvas.height = Math.round(STAGE_H * qs);
        ctx.setTransform(qs, 0, 0, qs, 0, 0);
      }
      const m0 = stateRef.current;
      // パリィスロー (C13): サーバは slowmoT を立てないため、パリィ成立
      // (parryFlash 0→0.4 の立ち上がり。スナップショットは 30Hz、0.4 秒 = 約12回見える)
      // を検出して 0.25 秒だけ表示を凍結する。
      if (m0) {
        // N-FFA-UI: 全員のパリィ成立を検出する (2 人のとき従来通り)。
        let parryRise = false;
        for (let i = 0; i < m0.fighters.length; i++) {
          const v = m0.fighters[i]?.parryFlash ?? 0;
          if (v > 0 && (prevParryRef.current[i] ?? 0) === 0) parryRise = true;
          prevParryRef.current[i] = v;
        }
        if (parryRise) {
          parryFreezeRef.current = 0.25;
          // O-SFX: パリィ成立の音。
          playOnlineSfx("parry");
        }
      }
      if (parryFreezeRef.current > 0) parryFreezeRef.current = Math.max(0, parryFreezeRef.current - dtS);
      let m = parryFreezeRef.current > 0 && displayRef.current ? displayRef.current : m0;
      if (m0 && parryFreezeRef.current <= 0) displayRef.current = m0;
      ctx.clearRect(0, 0, STAGE_W, STAGE_H);
      if (!m) {
        ctx.fillStyle = "#141226";
        ctx.fillRect(0, 0, STAGE_W, STAGE_H);
        ctx.fillStyle = "#ffffff";
        ctx.font = "28px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("対戦情報を待っています…", STAGE_W / 2, STAGE_H / 2);
        return;
      }
      // O-FPS1: 30Hzスナップショット間の位置補間。表示時刻は現在から
      // 表示遅延 K (P0-F。既定74ms = D=4F) 遅らせ、prev→curr を線形補間する。
      // 目標のスナップショットがまだ届いていない場合は最新のものをそのまま表示する
      // (alpha=1 にクランプ)。
      // パリィフリーズ中・初回スナップショット時は補間しない。
      if (parryFreezeRef.current <= 0 && prevSnapRef.current && currSnapRef.current && currSnapRef.current.state === m) {
        const prev = prevSnapRef.current;
        const curr = currSnapRef.current;
        const span = Math.max(1, curr.at - prev.at);
        // DOWN-KO-CINE-SLOW: 下ブラスト KO シネマティック中は表示時刻を遅らせる
        // (0.35 倍 = 65% 遅らせる)。シミュレーションは止めないため、終わった後に
        // 1.5 倍で遅れを戻す (catch-up)。蓄積する遅れは最大 0.39 秒
        // (0.6 秒 × 0.65)。パリィフリーズ中は補間しないためここでは適用しない。
        let effNow = now;
        if (downKoSlowRef.current > 0) {
          downKoSlowRef.current = Math.max(0, downKoSlowRef.current - dtS);
          downKoSlowOffsetRef.current += dtS * 0.65;
          effNow = now - downKoSlowOffsetRef.current * 1000;
        } else if (downKoSlowOffsetRef.current > 0) {
          // 遅れを戻す (1.5 倍速で表示を進める = 余分に 0.5 倍進める)。
          const bleed = Math.min(downKoSlowOffsetRef.current, dtS * 0.5);
          downKoSlowOffsetRef.current -= bleed;
          effNow = now - downKoSlowOffsetRef.current * 1000;
        }
        const alpha = Math.min(1, Math.max(0, (effNow - displayDelayRef.current - prev.at) / span));
        if (alpha <= 0) m = prev.state;
        else if (alpha < 1) m = lerpOnlineState(prev.state, curr.state, alpha);
      }
      // O-PREDICT: 自分のファイターだけ予測値に置き換える（描画のみ。HUD・判定はスナップショット側）。
      // パリィフリーズ中・下KOシネマティック中は置き換えない。
      if (predictEnabledRef.current && mySlotRef.current != null && m0 && !m0.over && m0.countdown <= 0 && parryFreezeRef.current <= 0 && downKoSlowRef.current <= 0) {
        const myIdx = mySlotRef.current - 1;
        const curr = currSnapRef.current;
        const base = predictBaseRef.current;
        if (curr && base) {
          const nowMs = performance.now();
          const est = estimatePredictTick(curr.tick, curr.at, nowMs, predictRttRef.current);
          let pred = predictStateRef.current;
          if (!pred || pred.tick < base.tick) {
            // 初回・再ベース直後：ベースから現在推定ティックまで再シミュレーション。
            const sim = simulatePredicted(base.state, myIdx, predictInputsRef.current, base.tick, est);
            pred = { state: sim.state, tick: base.tick + sim.ticks, at: nowMs };
            predictStateRef.current = pred;
          } else if (est > pred.tick) {
            // 増分：前回の予測から現在推定ティックまで進める。
            const sim = simulatePredicted(pred.state, myIdx, predictInputsRef.current, pred.tick, est);
            pred = { state: sim.state, tick: pred.tick + sim.ticks, at: nowMs };
            predictStateRef.current = pred;
          }
          if (pred && est - base.tick <= FIGHTER_PREDICT_MAX_TICKS) {
            const merged = mergePredictedFighter(m, pred.state, myIdx);
            if (merged) {
              m = merged;
              predictStatsRef.current.merged++;
            } else {
              predictStatsRef.current.skipped++;
            }
          }
        }
      }
      // カメラ: バウンディングボックス方式 (§37)。2人の外接矩形＋余白が画面に
      // 収まるようズームを決める。旧仕様は距離式 (縦 0.7 倍) で、ズームアウト
      // 下限 0.95 では可視幅 1347px しかなく、ブラスト間幅 1540〜1620px に
      // いる片方が画面外に出てルーペ頼みになっていた (C-1)。
      const cam = camRef.current;
      // 復活カメラ (C18): 復活開始の瞬間を検出して 0.9 秒だけ演出する。復活は
      // 0.9 秒のため、旧 0.6 秒では復活途中で切れて視点が戻っていた (C-6)。
      let respawner: MatchState["fighters"][number] | undefined;
      for (const f of m.fighters) { if (f.respawn > 0) { respawner = f; break; } }
      if (respawner && prevRespawnRef.current <= 0) {
        respawnCamRef.current = 0.9;
        // O-SFX: 復帰の音。
        playOnlineSfx("respawn");
      }
      prevRespawnRef.current = respawner ? respawner.respawn : 0;
      if (respawnCamRef.current > 0) respawnCamRef.current = Math.max(0, respawnCamRef.current - dtS);
      // 復帰台の降下トラッキング (V-RP1): platformT が 0 → >0 になった瞬間
      // (復活完了) の時刻を記録する。platformDyFor がここから降下を読む。
      for (const f of m.fighters) {
        const prev = prevPlatformTRef.current[f.id] ?? 0;
        if (f.platformT > 0 && prev <= 0) platformDescRef.current[f.id] = m.time;
        prevPlatformTRef.current[f.id] = f.platformT;
      }
      // ふっとび先読み (C15): ふっとび中のファイターの速度 (0.1 秒先) で外接矩形を
      // 広げる。目標点への加算はクランプに負けて潰れていたため、ボックス自体に
      // 含める (C-7)。2026-11-20: 係数はコメント通り 0.1 秒分に戻す。旧 0.25/0.2 秒
      // (横 0.25 秒) では発射速度 2000px/s で 500px ものボックス拡大になり、
      // 当たった瞬間にズームが跳んでいた (CAM-LOOK)。
      // 横の余白 220 (本家実測 2026-11-18: 中距離・密着の2点から逆算。
      // 中距離 268px 離れで 1.68 倍 → 可視幅 762、密着 69px 離れで 2.33 倍 →
      // 可視幅 549。両方とも (可視幅 − 2人の幅) / 2 ≒ 213〜220 になる。
      // 旧 140 では中距離で 2.13 倍まで寄りすぎ、本家より寄りすぎていた)。
      // N-FFA-UI: 外接矩形は全員分で作る (2 人のとき従来通り)。
      // DRAWP-3: map×4 のアロケーションを除去し、1回の走査で求める
      // (全員脱落の空配列なら min/max は ±Infinity のままになり、
      // 旧 Math.min(...[]) と同じ値になる)。
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const f of m.fighters) {
        // V-2706-NEW40: 脱落者とリスポーン待ち (復活台上の高所) は矩形から外す。
        // 入れたままでは落下死したキャラをカメラが映しにいってしまう。
        if (f.stocks <= 0 || f.respawn > 0) continue;
        if (f.x < minX) minX = f.x;
        if (f.x + f.w > maxX) maxX = f.x + f.w;
        if (f.y < minY) minY = f.y;
        if (f.y + f.h > maxY) maxY = f.y + f.h;
      }
      minX -= 220;
      maxX += 220;
      minY -= 110;
      maxY += 110;
      for (const f of m.fighters) {
        if (f.hitstun > 0.05) {
          const lx = f.vx * 0.1, ly = f.vy * 0.1;
          if (lx < 0) minX += lx; else maxX += lx;
          if (ly < 0) minY += ly; else maxY += ly;
        }
      }
      const boxW = Math.max(1, maxX - minX);
      const boxH = Math.max(1, maxY - minY);
      const fitScale = Math.min(STAGE_W / boxW, STAGE_H / boxH);
      // ズーム下限はステージのブラスト幅から決める (両端にいても画面内に収まる)。
      // 0.5〜0.6 まで引く (C-CAM1: 2026-11-19 ユーザー報告「吹っ飛んだ敵と地上の
      // 味方が両方画面外になる」。旧 minScale 1.0 は fitScale を切り上げ、両方を
      // 画面外に出していた。V-VIS2 の「0.83 で見にくい」は残るが、見えないより
      // 小さく見える方がまし。本家も離れればズームアウトする)。
      const blast0 = getStageCached(m.stageId).blast;
      const minScale = Math.max(0.5, Math.min(0.6, STAGE_W / (blast0.right - blast0.left)));
      // ズーム上限 2.3 (本家実測 2026-11-18: スマブラSP 終点 1v1 動画
      // Chrom vs Link 720p。離れている時リンク ~130px → 1.40、中距離クロム
      // ~148px → 1.68、密着時クロム ~205px → 2.33。マルス/クロム h=88)。
      // 旧 1.45 は本家の「離れている時」の倍率でしかなく、密着しても寄らな
      // かった (マリオ 78px が 113px = 画面高の 15.7% 止まり)。2.3 なら
      // マリオ 179px = 25% で本家の密着感になる。可視幅 1280/2.3 = 557px
      // (終点 860px の 65%) でステージも見切れない。
      let targetScale = Math.min(2.3, Math.max(minScale, fitScale));
      // 目標点はボックス中心 (ふっとび先読み込み)。
      let mx = (minX + maxX) / 2;
      let my = (minY + maxY) / 2;
      if (respawnCamRef.current > 0 && respawner) {
        // 復活中は少し引いてスポーンへ寄せる (C18)。
        targetScale *= 0.95;
        targetScale = Math.max(minScale, targetScale); // C-CAM1: 下限を割らない
        mx = mx * 0.75 + (respawner.x + respawner.w / 2) * 0.25;
        my = my * 0.75 + (respawner.y + respawner.h / 2) * 0.25;
      }
      if (m.suddenDeath) {
        // サドンデス (C17 / Screen Shrink): 中央にハード固定しない。両者の中点を
        // 追い続け、ブラスト縮小に連動してズームインするだけ。倍率は近似値
        // (V-0906-2: 本家の Sudden Death 中のズーム倍率は未確認。0.8→1.0 へ寄せた)。
        // 旧仕様は開始時に視点が中央へ飛んでいた。
        targetScale = Math.min(2.3, targetScale * (1 + (1 - m.blastScale) * 1.0));
      }
      // V-1706-NEW8: カズヤの投げの専用カメラアングル (本家 SmashWiki「Camera」:
      // カズヤの投げの多くは鉄拳風の専用カメラアングルを使う。1v1 限定)。
      const kazThrowCam = kazuyaThrowCamTarget(m);
      if (kazThrowCam) {
        mx = kazThrowCam.x;
        my = kazThrowCam.y;
        targetScale = Math.max(targetScale, kazThrowCam.scale);
      }
      // V-2911-NEW189: カズヤのつかみホールド中の専用カメラ。投げが始まれば
      // 投げカメラへ引き継ぐため、throwCam がある間はつかみカメラを使わない。
      const kazGrabCam = kazuyaGrabCamTarget(m);
      if (kazGrabCam && !kazThrowCam) {
        mx = kazGrabCam.x;
        my = kazGrabCam.y;
        targetScale = Math.max(targetScale, kazGrabCam.scale);
      }
      // 平滑は dt ベースの指数平滑 (C6)。旧 0.08/フレーム ≒ τ0.2 秒、旧 0.1 ≒ τ0.16 秒。
      // ふっとび中は追従を速くする (C-CAM1: τ 位置 0.16→0.08・ズーム 0.20→0.10)。
      // 2026-11-20: ふっとび中でない時の追従は遅くする (位置 τ0.16→0.25・ズーム
      // τ0.20→0.35)。旧値では歩行・小ジャンプのたびにカメラが追従して画面が
      // 揺れ続けた。本家のカメラは中立時は重く、ふっとび時だけ素早く追う
      // (CAM-SLOW)。ふっとび中の τ は変更なし。
      // V-1706-NEW8: カズヤの投げ中はふっとび中と同じ速い追従にする (専用アングルへの切り替え)。
      let launching = kazThrowCam != null || kazGrabCam != null;
      if (!launching) { for (const f of m.fighters) { if (f.hitstun > 0.05) { launching = true; break; } } }
      // tempo P1-8: ズームの追従を遅くする (通常時 τ0.35→0.5、ふっとび時 τ0.10→0.15)。
      // 位置の追従は変えない。
      const kScale = 1 - Math.exp(-dtS / (launching ? 0.15 : 0.5));
      const kPos = 1 - Math.exp(-dtS / (launching ? 0.08 : 0.25));
      // tempo P1-8: ズームのデッドゾーン (目標との差が 0.05 未満なら動かさない)。
      // 常時の呼吸 (距離が変わるたびに倍率が追従する) を止める。
      const scaleDiff = targetScale - cam.scale;
      if (Math.abs(scaleDiff) >= 0.05) cam.scale += scaleDiff * kScale;
      // カメラ中心の可動域はブラストから決める (ズームと連動)。ブラストラインを
      // 映さない範囲で、上下はブラスト上端 (ステージ別 -408〜-488) まで追えるようにする (旧 [280,460]
      // は狭く、上に吹っ飛んだ相手はすぐ画面外になっていた。C-2)。
      const halfW = STAGE_W / 2 / cam.scale;
      const halfH = STAGE_H / 2 / cam.scale;
      const blastL = blast0.left + halfW, blastR = blast0.right - halfW;
      const blastT = blast0.top + halfH, blastB = blast0.bottom - halfH;
      const cxT = blastL > blastR ? (blast0.left + blast0.right) / 2 : Math.min(blastR, Math.max(blastL, mx));
      const cyT = blastT > blastB ? (blast0.top + blast0.bottom) / 2 : Math.min(blastB, Math.max(blastT, my));
      // デッドゾーン (CAM-DZ / 2026-11-20): 目標中心が現在位置から 40px
      // (ワールド単位) 以内ならカメラを動かさない。超えた分だけ目標を現在位置へ
      // 引き戻してから追従する (境界で連続)。デッドゾーンなしでは中点の 1px の
      // 動きでもカメラが追従し、歩行・待機のたびに画面が漂い続けた。半径 40px は
      // 較正値 (本家の正確な値は未確認)。ふっとび時は目標が数百 px 動くため
      // 実質的に影響しない。
      const dzX = cxT - cam.x, dzY = cyT - cam.y;
      const dzD = Math.hypot(dzX, dzY);
      let txT = cxT, tyT = cyT;
      if (dzD > 0 && dzD <= 40) { txT = cam.x; tyT = cam.y; }
      else if (dzD > 40) { const dzS = (dzD - 40) / dzD; txT = cam.x + dzX * dzS; tyT = cam.y + dzY * dzS; }
      cam.x += (txT - cam.x) * kPos;
      cam.y += (tyT - cam.y) * kPos;
      ctx.save();
      // ズームは排他 (§37)。優先度: finish > downKo > ko > special > hit。旧仕様は ko・finish・
      // special・hit を独立に掛け算し、最悪で基本 1.45 倍 × 各ズーム ≒ 3 倍まで跳ねた。
      // 合成ズームは基本スケールの 1.5 倍を上限とする。基本の上限が 2.3 になったため
      // 合成後の総ズームは 2.4 で頭打ちする (2.3 × 仕上げ 1.45 = 3.34 は寄りすぎ。tempo P1-8)。
      // V-0906-2: 各倍率は近似値 (本家の実測未確認。旧仮置き 1.3/1.15 から寄せた)。
      const kz = m.koZoom;
      const sz = m.specialZoom;
      const fz = m.finishZoom;
      const dk = m.downKoCine;
      const hz = m.hitZoom;
      let scale = cam.scale;
      let cx = cam.x;
      let cy = cam.y;
      let zoomMul = 1;
      let zoomW = 0;
      let zx = 0, zy = 0;
      if (fz && fz.t > 0) {
        // フィニッシュズーム (C9): 赤い勝利確定演出。ズーム ×1.45 (近似値。V-0906-2)。
        const w3 = Math.min(1, fz.t / 0.5);
        zoomMul = 1 + 0.45 * w3; zoomW = w3; zx = fz.x; zy = fz.y;
      } else if (dk && dk.t > 0) {
        // 下ブラスト KO シネマティック (DOWN-KO-CINE): 下へ落ちていくキャラを
        // カメラが追ってズームインする。中心は撃墜点から落下残像へ下がっていく
        // (進行度で 260px 下へ)。ズーム ×1.35、立ち上がりは koZoom と同じ
        // イージング (12% で立ち上げ、70% で保持、残り 30% で減衰)。
        const t0 = dk.t0 ?? 1.0;
        const p = Math.min(1, Math.max(0, 1 - dk.t / t0));
        const w = p < 0.12 ? p / 0.12 : p < 0.7 ? 1 : Math.max(0, 1 - (p - 0.7) / 0.3);
        zoomMul = 1 + 0.35 * w; zoomW = w; zx = dk.x; zy = dk.y + p * 260;
      } else if (kz && kz.t > 0) {
        // 立ち上がりをイージングする (C5): 発火フレームに即最大ズームだったのを、
        // 最初の 12% で立ち上げ、70% で保持し、残り 30% で減衰させる。
        const t0 = kz.t0 ?? 0.6;
        const p = Math.min(1, Math.max(0, 1 - kz.t / t0));
        const w = p < 0.12 ? p / 0.12 : p < 0.7 ? 1 : Math.max(0, 1 - (p - 0.7) / 0.3);
        // 決着 KO (finishing 中) はさらに大きくズームする。
        zoomMul = 1 + (m.finishing > 0 ? 0.45 : 0.25) * w; zoomW = w; zx = kz.x; zy = kz.y;
      } else if (sz && sz.t > 0) {
        // スペシャルズーム (C2): 青いとどめ演出。ズーム ×1.25 (近似値。V-0906-2)。
        const w2 = Math.min(1, sz.t / 0.35);
        zoomMul = 1 + 0.25 * w2; zoomW = w2; zx = sz.x; zy = sz.y;
      } else if (hz && hz.t > 0) {
        // ヒットズーム (C11): 重い一撃の瞬間の小ズーム ×1.05 (0.15 秒)。
        zoomMul = 1 + 0.05 * (hz.t / 0.15);
      }
      zoomMul = Math.min(zoomMul, 1.5);
      scale *= zoomMul;
      // tempo P1-8: 合成後の総ズーム上限 2.8 → 2.4 (基本 2.3 × 仕上げ 1.45 = 3.34
      // は寄りすぎて可視幅 457px = 終点の 53% しか見えなくなるため。基本の
      // 上限 2.3 自体は本家実測と同等か控えめなので変えない)。
      scale = Math.min(scale, 2.4);
      // 2026-11-20: 旧ガード `scale <= max(minScale, fitScale) * 1.1` を撤廃
      // (CAM-GUARD)。fitScale はふっとび先読みで当たった瞬間に急落するため、
      // 描画スケールに直接ガードを掛けると平滑化 (kScale) をバイパスして
      // 1 フレームで 2.0→1.19 のようなズームのスナップが起きていた (実測)。
      // 両者を画面に収める役割は基本カメラ (targetScale がボックスにフィット)
      // が担い、描画スケールは滑らかな cam.scale に KO 等のイベントズームを
      // 合成したものだけにする。総ズーム上限 2.8 は残す。
      cx += (zx - cx) * zoomW;
      cy += (zy - cy) * zoomW;
      // N-2306-NEW6: リプレイ再生中のカメラ (ズーム・パン)。自動カメラの
      // 上から重ねる (phase が input-replay のときだけ。総ズームは 0.5〜2.5 倍)。
      if (phaseRef.current === "input-replay") {
        const rc = replayCamRef.current;
        scale = Math.min(2.5, Math.max(0.5, scale * rc.zoom));
        cx += rc.panX;
        cy += rc.panY;
      }
      // 画面シェイク (C12 / C8): カメラを動かす方式 (桜井式)。ステージ + ファイター全体が揺れる。
      // §37: 30Hz スナップショットの m.time を使うとシェイクの位相がフレームごとに
      // 約 6.4rad 飛んでノイズ状になるため、rAF のローカル時刻 (now) を使う。
      // ローカル側は 120Hz の m.time が滑らかなため m.time のまま。
      const sh = shakeOffset(m.shake, m.shakeKind ?? null, now / 1000);
      ctx.translate(STAGE_W / 2 + sh.x, STAGE_H / 2 + sh.y);
      ctx.scale(scale, scale);
      ctx.translate(-cx, -cy);
      // 視差には合成後の中心 (cx/cy) を渡す (C8。旧 cam.x/cam.y では KO ズーム中にずれていた)。
      // シェイクの減衰はエンジン側 (tickOnce。サーバ側も共有) で行う (C1)。
      // UI 側の減衰行は二重減衰になるため廃止。
      // 3D 表示: 背景・足場・ファイターを WebGL で描けたら 2D の drawStage / drawFighter
      // は飛ばす (2D はエフェクトだけ)。失敗したら 2D に戻る。シェイクはカメラ中心に
      // 画面→ワールド換算 (-sh/scale) で入れる。
      let did3d = false;
      if (use3dRef.current) {
        did3d = render3dFrame(m, cx - sh.x / scale, cy - sh.y / scale, scale);
      }
      if (!did3d) drawStage(ctx, m.stageId, m.time, m.platforms, cx, cy, m.transformForm, m.acidY, buildStageBackdropInfo(m, stageFormRef.current));
      // スペシャルズーム / フィニッシュズーム / 下ブラスト KO シネマティックの立ち上がり
      // (C2・C9・DOWN-KO-CINE): 青・赤・白の火花だけ出す
      // (オンラインにスローは入れない。パリィスローだけクライアント側で再現する)。
      const szOn = !!(sz && sz.t > 0);
      const fzOn = !!(fz && fz.t > 0);
      if (szOn && !prevSpecialRef.current && sz) {
        sparkRef.current.push({ x: sz.x, y: sz.y, life: 30, max: 30, big: true });
        playFighterSfx("zoom-special");
      }
      if (fzOn && !prevFinishRef.current && fz) {
        sparkRef.current.push({ x: fz.x, y: fz.y, life: 30, max: 30, big: true });
        playFighterSfx("zoom-finish");
      }
      // 下ブラスト KO シネマティックの立ち上がり (DOWN-KO-CINE): 白いフラッシュの
      // 火花と、表示だけのスロー (DOWN-KO-CINE-SLOW)。シミュレーションは止めない
      // (オンラインにスローは入れない方針のまま)。補間アルファの時刻を 0.35 倍に
      // することで見た目だけ 0.6 秒スローにし、終わった後に 1.5 倍で遅れを戻す。
      const dkOn = !!(dk && dk.t > 0);
      if (dkOn && !prevDownKoRef.current && dk) {
        sparkRef.current.push({ x: dk.x, y: dk.y, life: 30, max: 30, big: true });
        playFighterSfx("zoom-special");
        downKoSlowRef.current = 0.6;
      }
      prevSpecialRef.current = szOn;
      prevFinishRef.current = fzOn;
      prevDownKoRef.current = dkOn;
      // 腹ブレイクの破砕演出 (KR-1): bellyBreak の立ち上がりで腹の位置に
      // 破片 (火花) を散らす。音はエンジンの shieldBreaks イベントと
      // shieldBreak の立ち上がりで鳴る (handleMatchSfx / detectAttackStats)。
      const bbOn = !!(m.bellyBreak && m.bellyBreak.t > 0);
      if (bbOn && !prevBellyBreakRef.current && m.bellyBreak) {
        const bx = m.bellyBreak.x, by = m.bellyBreak.y;
        sparkRef.current.push({ x: bx, y: by, life: 30, max: 30, big: true });
        for (let i = 0; i < 7; i++) {
          const ang = (i / 7) * Math.PI * 2 + 0.3;
          sparkRef.current.push({ x: bx + Math.cos(ang) * 34, y: by + Math.sin(ang) * 26, life: 22, max: 22, big: false });
        }
      }
      prevBellyBreakRef.current = bbOn;
      drawProjectiles(ctx, m);
      detectReflectFlash(m);
      drawCrownItems(ctx, m);
      drawGyroItems(ctx, m);
      drawBombItems(ctx, m);
      drawSteveWorld(ctx, m);
      drawSteveMinePops(ctx, m);
      detectThrowFlash(m);
      detectAttackStats(m);
      // 3D 表示が成功したフレームはファイターも 3D で描き済みのため 2D は飛ばす。
      // 2D 描画: 復帰台の降下中はキャラも台と同じだけ上から降りる (V-RP1)。
      // V-2201-NEW1/NEW4: 首位の輝き・フィニッシュズームの驚き顔の対象を決める。
      const firstId = firstPlaceFighterId(m);
      const fzNow = m.finishZoom;
      let shockedId = -1;
      if (fzNow && fzNow.t > 0) {
        let bestD = Infinity;
        for (const ff of m.fighters) {
          const d = Math.hypot(ff.x + ff.w / 2 - fzNow.x, ff.y + ff.h / 2 - fzNow.y);
          if (d < bestD) { bestD = d; shockedId = ff.id; }
        }
      }
      // FS-NEW4: 切りふだ待機中は画面を軽く暗転する (本家: 待機に入ると画面が暗くなる)。
      // ファイターより先に描くため待機中のファイター自体は暗くならない。
      if (m.fighters.some((ff) => ff.fsStandby)) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = "rgba(0,0,0,0.22)";
        ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
        ctx.restore();
      }
      // V-2911-NEW190: 画面KO中は残りのファイターのインジケーターを消す
      // (koKind === "screen" かつ respawn > 0 の間。KOされた側は drawFighter が
      // respawn > 0 で描かないため、残りの側だけ hideMarker で消す)。
      const screenKoActive = m.fighters.some((ff) => ff.koKind === "screen" && ff.respawn > 0);
      if (!did3d) m.fighters.forEach((f, i) => {
        const dy = platformDyFor(f, m.time);
        // S-2511-NEW10 (1906): 味方の半透明 (トグルがオン・チーム戦・自分の
        // チームの味方のときだけ alpha 0.5 で描く。3D 表示時は本体が 3D 描画
        // のため対象外。観戦者は mySlot がないため半透明にならない)。
        const myFighter = mySlotRef.current != null ? m.fighters[mySlotRef.current - 1] : undefined;
        const myTeam = myFighter?.team ?? -1;
        const isTeammate = m.teamMode && myTeam >= 0 && f.team === myTeam && f.id !== myFighter?.id;
        if (teammateTranslucentRef.current && isTeammate) {
          ctx.save();
          ctx.globalAlpha = 0.5;
          drawFighter(ctx, dy !== 0 ? { ...f, y: f.y + dy } : f, COLORS[i], m.time, m.fighters[1 - i], m.platforms, colorFilterFor(f.charId, i === mySlotRef.current - 1 ? myColorRef.current : oppColorRef.current), f.id === firstId, f.id === shockedId, m.stageId, screenKoActive);
          ctx.restore();
        } else {
          drawFighter(ctx, dy !== 0 ? { ...f, y: f.y + dy } : f, COLORS[i], m.time, m.fighters[1 - i], m.platforms, colorFilterFor(f.charId, i === mySlotRef.current - 1 ? myColorRef.current : oppColorRef.current), f.id === firstId, f.id === shockedId, m.stageId, screenKoActive);
        }
      });
      // V-1706-21: 3D 表示時はファイター本体は 3D で描き済みだが、シールド・
      // マーカー等のオーバーレイと剣の軌跡だけ 2D で重ねる (攻撃ポーズ・状態
      // オーバーレイは 2D の体に絡むため対象外。drawStateOverlay は現在 no-op)。
      if (did3d) m.fighters.forEach((f, i) => {
        const anim3d = computeFighterAnim(f, m.time);
        drawFighterOverlays(ctx, f, m.time, COLORS[i], anim3d.stars, f.id === firstId, screenKoActive);
        // 剣の軌跡だけ (drawAttackOverlay は現在軌跡のみを描く。体は 3D 側にあるため二重描画なし)。
        drawAttackOverlay(ctx, f, anim3d, f.x + f.w / 2, f.y + f.h / 2, f.facing, m.time);
      });
      if (m.bobOmb) drawBobOmb(ctx, m.bobOmb, m.time);
      // 着地の土ぼこり (メテオ着地 / タンブル着地。ワールド座標)。
      updateLandingDust(dustRef.current, landPrevRef.current, meteorRef.current, m.fighters, m.time, COLORS, m.finishZoomVictimId);
      drawDust(ctx, dustRef.current);
      // 下ブラスト KO シネマティック (DOWN-KO-CINE): 撃墜されたキャラの落下
      // 残像をカメラの追う先に描く。残像は撃墜点からゆっくり (スローで) 下へ
      // 落ち、速度線と白いフラッシュを伴う。1 秒で消える。3D 表示中は描かない。
      // drawCharacter を直接呼ぶ (drawFighter 経由だと fighterFrameFor の
      // ジャンプ追跡がクローンの id で共有状態を汚すため)。ベクター体のみ。
      const dkCine = m.downKoCine;
      if (!did3d && dkCine && dkCine.t > 0) {
        const dkT0 = dkCine.t0 ?? 1.0;
        const dkProg = Math.min(1, Math.max(0, 1 - dkCine.t / dkT0));
        const dkVictim = m.fighters.find((ff) => ff.id === dkCine.victimId);
        if (dkVictim) {
          const fallY = dkCine.y + dkProg * 320;
          const ghost = { ...dkVictim, x: dkCine.x - dkVictim.w / 2, y: fallY - dkVictim.h / 2, vx: 0, vy: 600, hitstun: 0.5, tumble: true, attack: null };
          const ghostAnim = computeFighterAnim(ghost, m.time);
          ctx.save();
          ctx.globalAlpha = Math.max(0, 0.6 * (1 - dkProg * 0.7));
          drawCharacter(ctx, dkVictim.charId, dkCine.x, fallY, dkVictim.h, dkVictim.facing, m.time, "idle", ghostAnim, { colorFilter: gradeFilterCached(dkVictim.charId, m.stageId) });
          ctx.restore();
          // 速度線 (残像の後ろに白い縦線 3 本)
          ctx.save();
          ctx.globalAlpha = Math.max(0, 0.5 * (1 - dkProg));
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 3;
          for (let i = 0; i < 3; i++) {
            const ox = (i - 1) * 22;
            ctx.beginPath();
            ctx.moveTo(dkCine.x + ox, fallY - dkVictim.h / 2 - 40);
            ctx.lineTo(dkCine.x + ox, fallY - dkVictim.h / 2 - 110);
            ctx.stroke();
          }
          ctx.restore();
          // 白いフラッシュ (立ち上がりで撃墜点に広がるリング)
          if (dkProg < 0.25) {
            const fr = dkProg / 0.25;
            ctx.save();
            ctx.globalAlpha = 0.7 * (1 - fr);
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = 4;
            ctx.beginPath();
            ctx.arc(dkCine.x, dkCine.y, 20 + fr * 90, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }
          // ヴィネット (画面の四隅を少し暗くして CG 感を出す。進行度で濃くなる)。
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          const vig = ctx.createRadialGradient(ctx.canvas.width / 2, ctx.canvas.height / 2, Math.min(ctx.canvas.width, ctx.canvas.height) * 0.35, ctx.canvas.width / 2, ctx.canvas.height / 2, Math.max(ctx.canvas.width, ctx.canvas.height) * 0.75);
          vig.addColorStop(0, "rgba(0,0,0,0)");
          vig.addColorStop(1, `rgba(0,0,0,${(0.28 * Math.sin(dkProg * Math.PI)).toFixed(3)})`);
          ctx.fillStyle = vig;
          ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
          ctx.restore();
        }
      }
      // 崖つかみパーティクル (V-B2: ledge への遷移で白い小閃光)。
      detectLedgeGrab(m.fighters, prevLedgeRef.current, sparkRef.current);
      // V-2106-9: 崖つかみ回数制限を超えた接近で崖端に火花だけ出す (つかめない)。
      let mainPlat = m.platforms[0];
      for (const p of m.platforms) { if (!p.oneWay) { mainPlat = p; break; } }
      detectLedgeGrabDenied(m.fighters, prevLedgeDeniedRef.current, sparkRef.current, mainPlat);
      // ダークダイブ頂点の爆発 (V-E29)。
      detectDarkDiveBurst(m, sparkRef.current);
      // ダメージが増えたら数字と火花を出す (ヒットイベントがないためダメージ変化から作る)。
      m.fighters.forEach((f, i) => {
        const prev = prevDamageRef.current[i];
        const dmg = Math.round(f.damage);
        if (dmg > prev && f.stocks > 0) {
          const delta = dmg - prev;
          const px = f.x + f.w / 2;
          const py = f.y - 10;
          popRef.current.push({ x: px, y: py, text: `+${delta}%`, life: 50, big: delta >= 10 });
          // ヒット火花の属性 (V-SP1): サーバから届く state の被害者の lastHitEffect を読む
          // (オンラインは hitEvents を受け取らないため)。属性がない場合は無属性 (白/黄)。
          // N-0906-A/B: 致命・角度は直近ヒットのものだけ使う。ルーペダメージ等の
          // ダメージ変化 (直近ヒットなし) では古いフラグを使わないよう、ヒット時刻
          // (lastHitAt) が 0.5 秒以内かどうかで判定する。
          const freshHit = m.time - (f.lastHitAt ?? -99) < 0.5;
          sparkRef.current.push({ x: px, y: f.y + f.h / 2, life: 26, max: 26, big: delta >= 10, effect: f.lastHitEffect ?? undefined, deadly: freshHit ? f.lastHitDeadly : undefined, angleRad: freshHit ? (f.lastHitAngleRad ?? undefined) : undefined });
          // 被弾フラッシュの大きさ用に直近のヒットを記録 (drawFighter が読む)。
          hitFlashById.set(f.id, { at: m.time, damage: delta });
          // V-0906-NEW3: 最大ふっとばし速度 (与えた側 = lastHitBy に、受けた側のふっとび速度を付ける)。
          const atkIdx = (f.lastHitBy ?? 0) - 1;
          if (atkIdx >= 0) {
            const lSpd = Math.hypot(f.vx, f.vy) / 50;
            if (lSpd > DETAIL_STATS.maxLauncherSpeed[atkIdx]) DETAIL_STATS.maxLauncherSpeed[atkIdx] = lSpd;
          }
          // O-SFX: ヒット音 (1 ヒット 1 回。描画タイミングで鳴らす)。
          // 投げ (つかまれていた相手の解放 + ダメージ)・つかみ攻撃は別種で鳴らす。
          const prevTrack = prevSoundTrackRef.current[i];
          if (prevTrack && prevTrack.grabbedBy != null && f.grabbedBy == null) {
            playOnlineSfx("throw");
          } else if (f.grabbedBy != null) {
            playOnlineSfx("pummel");
          } else {
            const atk = m.fighters[1 - i].attack;
            const smashHit = atk != null && (atk.kind === "fsmash" || atk.kind === "usmash" || atk.kind === "dsmash");
            if (f.lastHitEffect === "electric") playOnlineSfx("hit-electric");
            else if (f.lastHitEffect === "flame") playOnlineSfx("hit-fire");
            else if (smashHit) playOnlineSfx("hit-smash");
            else if (delta >= 10) playOnlineSfx("hit-strong");
            else if (delta >= 4) playOnlineSfx("hit-mid");
            else playOnlineSfx("hit-weak");
          }
          // 重い一撃ほど画面フラッシュを大きく (本家式: 白い閃光だけ。画面の揺れは
          // サーバー側エンジンがノックバック量で決めているため、ここでは足さない)。
          flashRef.current = Math.max(flashRef.current, Math.min(0.85, 0.08 + delta * 0.02));
          // V-2911-NEW201: 重い一撃のリング (ローカル FighterGame.tsx の
          // h.heavy 時の ringRef.current.push と同等。オンラインは hitEvents を
          // 受け取らないため、ローカルと同じ「重い」の目安 delta >= 10 で代用)。
          if (delta >= 10) {
            ringRef.current.push({ x: px, y: f.y + f.h / 2, life: 26, max: 26 });
          }
          // C-CTL-NEW3: 振動 (被弾時。自分のファイターだけ。10% 以上の被弾で強く振動)。
          if (i === mySlotRef.current - 1 && ctlSettingsRef.current.rumble) rumbleGamepad(delta >= 10);
          // メテオ (下向きの大ノックバック): 受けた側が着地したら土ぼこりを出す。
          if (f.vy > 300 && !f.shielding) {
            meteorRef.current[i] = m.time;
          }
        }
        prevDamageRef.current[i] = dmg;
      });
      // ストックが減ったら KO スプラッシュ (ヒットイベントがないためストック変化から作る)。
      // KO 位置はスナップショットでは分からないため、2人の中心に出す。
      if (!stocksInitRef.current) {
        prevStocksRef.current = m.fighters.map((f) => f.stocks);
        stocksInitRef.current = true;
      } else {
        m.fighters.forEach((f, i) => {
          if (f.stocks < prevStocksRef.current[i]) {
            // ポート色の方向性ブラスト (V-B1): KO 位置は敗者の現在位置 (撃墜直後は
            // ブラスト外に留まる)。KO 文字・金リング・KO 時の画面白フラッシュは
            // 出さない (ヒット時の白フラッシュは別系統のため残す)。
            const kx = f.x + f.w / 2;
            const ky = f.y + f.h / 2;
            const { dx, dy } = koBlastDir(kx, ky);
            koSplashRef.current.push({ x: kx, y: ky, life: 75, max: 75, final: f.stocks === 0, dirX: dx, dirY: dy, color: COLORS[i] });
            // HUD の % バースト / 勝者の炎用。
            koBurstRef.current = { loser: i + 1, seq: (koBurstRef.current?.seq ?? 0) + 1, at: m.time };
            // O-SFX: KO の音 (スター KO は ko-star、それ以外は ko-blast)。
            playOnlineSfx(f.koKind === "star" ? "ko-star" : "ko-blast");
          }
          prevStocksRef.current[i] = f.stocks;
        });
      }
      // O-SFX: ジャンプ/着地/シールド/受け身/ふみつけ/回避/つかみ/必殺の立ち上がり。
      // (30Hz スナップショット + rAF で見る。補間は位置だけで、離散値は最新
      // スナップショットの値そのままのため、立ち上がりは 1 回だけ検出できる。
      // ヒット/KO ブロックの後に更新するため、ヒット判定側は前フレームの値を見られる。)
      m.fighters.forEach((f, i) => {
        const prev = prevSoundTrackRef.current[i];
        if (!prev) {
          prevSoundTrackRef.current[i] = snapshotFighterSoundTrack(f);
          return;
        }
        // ジャンプ / 2段ジャンプ (jumpsLeft の減少。前スナップで地上にいたら通常ジャンプ)。
        if (f.jumpsLeft < prev.jumpsLeft) {
          playOnlineSfx(prev.grounded ? "jump" : "double-jump");
        }
        // 着地 (地上への遷移。落下速度 650px/s 超ならハード着地。復帰中は除く)。
        if (!prev.grounded && f.grounded && f.respawn <= 0) {
          playOnlineSfx(prev.vy > 650 ? "land-hard" : "land");
        }
        // シールドブレイク (気絶タイマーの立ち上がり) とシールドヒット。
        // (自然減衰は 1 スナップショットあたり 0.6 のため、1.5 超の減少だけを
        // シールドヒットとみなす。1% の弱攻撃でも 2.38 以上減る。)
        // V-2911-NEW211: ふっとび口笛 (flyWhistleT の 0→正への立ち上がりで 1 回だけ。
        // サーバーからのスナップショットは全状態を含むため flyWhistleT が届く)。
        if (prev.flyWhistleT <= 0 && f.flyWhistleT > 0) playOnlineSfx("fly-whistle");
        if (prev.shieldBreak <= 0 && f.shieldBreak > 0) {
          playOnlineSfx("shield-break");
          // V-2911-NEW201: シールドブレイクのリング (ローカルの ev.breaks 時の
          // ringRef.current.push と同等。life 30 / max 30、位置はファイター中心)。
          ringRef.current.push({ x: f.x + f.w / 2, y: f.y + f.h / 2, life: 30, max: 30 });
          // C-CTL-NEW3: 振動 (シールドブレイク時。自分のファイターだけ。強)。
          if (i === mySlotRef.current - 1 && ctlSettingsRef.current.rumble) rumbleGamepad(true);
        } else if (f.shielding && prev.shield - f.shield > 1.5) {
          playOnlineSfx("shield-hit");
        }
        // 受け身 (techFlash の立ち上がり)。
        if (prev.techFlash <= 0 && f.techFlash > 0) playOnlineSfx("tech");
        // ふみつけ (踏んだ回数の増加)。
        if (f.footstools > prev.footstools) playOnlineSfx("footstool");
        // 崖つかみ (ledge への遷移。パーティクルの detectLedgeGrab と同じ判定)。
        if (!prev.ledge && f.ledge != null) playOnlineSfx("ledge-grab");
        // 回避 (dodge の立ち上がり。種類で鳴き分ける)。
        if (!prev.dodgeKind && f.dodge) {
          playOnlineSfx(f.dodge.kind === "air" ? "air-dodge" : f.dodge.kind === "roll" ? "roll" : "spot-dodge");
        }
        // つかみ (grabbing の立ち上がり)。
        // (注: playOnlineCharSfx(f.charId, "grab") は SFX 表に "grab" がなく
        // no-op だったため削除。つかみ音は上の playOnlineSfx("grab") が担う)。
        if (prev.grabbing == null && f.grabbing != null) {
          playOnlineSfx("grab");
        }
        // 必殺ワザ・スマッシュ・ダッシュ攻撃の発動 (attack の立ち上がり/種類変化)。
        if (f.attack && (prev.attackKind == null || prev.attackKind !== f.attack.kind)) {
          const k = f.attack.kind;
          if (k === "neutralB" || k === "sideB" || k === "upB" || k === "downB" || k === "fsmash" || k === "usmash" || k === "dsmash" || k === "dash") {
            playOnlineCharSfx(f.charId, k);
          }
        }
        prevSoundTrackRef.current[i] = snapshotFighterSoundTrack(f);
      });
      compactAlive(popRef.current);
      for (const p of popRef.current) {
        p.life -= 1;
        p.y -= 1.6;
        ctx.save();
        ctx.globalAlpha = Math.max(0, p.life / 50);
        ctx.font = `900 ${p.big ? 68 : 44}px system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.lineWidth = 7;
        ctx.strokeStyle = "rgba(0,0,0,0.65)";
        ctx.strokeText(p.text, p.x, p.y);
        ctx.fillStyle = p.big ? "#ffd60a" : "#ffffff";
        ctx.fillText(p.text, p.x, p.y);
        ctx.restore();
      }
      compactAlive(sparkRef.current);
      for (const sp of sparkRef.current) {
        sp.life -= 1;
        const prog = 1 - sp.life / sp.max;
        ctx.save();
        ctx.globalAlpha = Math.max(0, sp.life / sp.max);
        // ヒット火花の属性色 (V-SP1。本家: 炎=赤オレンジの点滅、闇=影の炎、
        // 斬撃=切り裂き、魔法=煌めき、電気=稲妻)。属性がない場合は従来通り
        // (重い一撃は黄、それ以外は白)。白フラッシュの原則は維持。
        const eff = sp.effect;
        const flick = Math.floor(sp.life / 2) % 2 === 0; // 炎の点滅 (2 tick ごと)
        ctx.strokeStyle = eff === "flame" ? (flick ? "#ff5a1f" : "#ffb020")
          : eff === "darkness" ? "#7b2ff7"
          : eff === "slash" ? "#cfe8ff"
          : eff === "magic" ? "#ff9ff3"
          : eff === "electric" ? "#7fd4ff"
          : eff === "rage" ? "#ff2a2a"
          : sp.big ? "#ffd60a" : "#ffffff";
        ctx.lineWidth = sp.big ? 8 : 4;
        // 電気は稲妻 (本家: 電気属性のヒットはギザギザの稲妻。魔神拳の電撃も同じ)。
        // 4 方向にジグザグの稲妻を出す。斬撃は三日月形 (V-E32)、
        // それ以外は星型バースト (V-0906-NEW6)。レイジは赤いバーストで一回り大きい。
        if (eff === "electric") {
          for (let i = 0; i < 4; i++) {
            const a = Math.PI / 4 + (i / 4) * Math.PI * 2;
            const px = Math.cos(a), py = Math.sin(a);
            const qx = -py, qy = px;
            const r1 = (sp.big ? 56 : 36) + prog * 20;
            const r0 = 8 + prog * 14;
            const zig = i % 2 === 0 ? 1 : -1;
            ctx.beginPath();
            ctx.moveTo(sp.x + px * r0, sp.y + py * r0);
            ctx.lineTo(sp.x + px * (r1 * 0.35) + qx * 6 * zig, sp.y + py * (r1 * 0.35) + qy * 6 * zig);
            ctx.lineTo(sp.x + px * (r1 * 0.6) + qx * -7 * zig, sp.y + py * (r1 * 0.6) + qy * -7 * zig);
            ctx.lineTo(sp.x + px * (r1 * 0.85) + qx * 5 * zig, sp.y + py * (r1 * 0.85) + qy * 5 * zig);
            ctx.lineTo(sp.x + px * r1, sp.y + py * r1);
            ctx.stroke();
          }
        } else {
          if (eff === "slash") {
            // V-E32: 斬撃は Brawl 以降の三日月形 (2つの弧で囲む三日月パス。角度は位置ハッシュから決定的に)。
            const ang = ((sp.x * 0.37 + sp.y * 0.73) % (Math.PI * 2));
            const span = Math.PI * 0.55;
            const R = (sp.big ? 56 : 36) + prog * 20 + 18;
            const inner = R - 12;
            const offX = Math.cos(ang) * R * 0.18, offY = Math.sin(ang) * R * 0.18;
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, R, ang - span / 2, ang + span / 2);
            ctx.arc(sp.x + offX, sp.y + offY, inner, ang + span / 2, ang - span / 2, true);
            ctx.closePath();
            ctx.fillStyle = "rgba(255,255,255,0.95)";
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.stroke();
          } else {
            // V-0906-NEW6: 通常ヒットは星型バースト (本家: 中心が太く先が尖る星型の閃光。
            // 旧は 8 本の均等な放射線でアスタリスクに見えた)。8 尖の星を属性色で塗る。
            // 中心の白い円は後段で描く (斬撃は三日月だけで円は描かない。V-E32)。
            const rOuter = (sp.big ? 56 : 36) + prog * 20 + (eff === "rage" ? 20 : 0);
            ctx.fillStyle = ctx.strokeStyle;
            drawStar(ctx, sp.x, sp.y, rOuter, Math.max(4, rOuter * 0.28), 8);
          }
        }
        // N-0906-A: 致命エフェクト (本家 SmashWiki「Knockback」Deadly Blow:
        // KO が決まる威力の攻撃が当たった瞬間に赤と黒の稲妻が出る。ヒットより
        // 少し遅れて出るため、火花より長めに残す)。赤と黒のジグザグ稲妻を
        // 電気属性と同じ形で描く (色だけ赤・黒に変える)。
        if (sp.deadly) {
          for (let i = 0; i < 4; i++) {
            const a = Math.PI / 4 + (i / 4) * Math.PI * 2;
            const px = Math.cos(a), py = Math.sin(a);
            const qx = -py, qy = px;
            const r1 = (sp.big ? 64 : 44) + prog * 20;
            const r0 = 8 + prog * 14;
            const zig = i % 2 === 0 ? 1 : -1;
            ctx.strokeStyle = i % 2 === 0 ? "#ff2a2a" : "#111111";
            ctx.lineWidth = 5;
            ctx.beginPath();
            ctx.moveTo(sp.x + px * r0, sp.y + py * r0);
            ctx.lineTo(sp.x + px * (r1 * 0.35) + qx * 6 * zig, sp.y + py * (r1 * 0.35) + qy * 6 * zig);
            ctx.lineTo(sp.x + px * (r1 * 0.6) + qx * -7 * zig, sp.y + py * (r1 * 0.6) + qy * -7 * zig);
            ctx.lineTo(sp.x + px * (r1 * 0.85) + qx * 5 * zig, sp.y + py * (r1 * 0.85) + qy * 5 * zig);
            ctx.lineTo(sp.x + px * r1, sp.y + py * r1);
            ctx.stroke();
          }
        }
        // N-0906-B: アングルインジケーター (本家 SmashWiki「Knockback」:
        // ヒット時に吹っ飛び角度を示す破片・泡・線が出る)。吹っ飛び方向
        // (sp.angleRad) に沿って 5 枚の小片を散らす。
        // V-2706-NEW35: Ultimate では強い攻撃のふっとびに明るい青の
        // アングルインジケーターが出る (SmashWiki「Super Smash Bros. Ultimate」:
        // "Knockback dealt by strong attacks will show a bright blue angle indicator")。
        // 強いヒット (big) は属性色ではなく明るい青 (#35b6ff) で描く。
        if (sp.angleRad != null) {
          ctx.strokeStyle = sp.big ? "#35b6ff" : eff === "flame" ? "#ffb020" : eff === "electric" ? "#7fd4ff" : "#ffffff";
          ctx.lineWidth = 3;
          for (let i = -2; i <= 2; i++) {
            const a = sp.angleRad + i * 0.22;
            const r0 = 16 + prog * 10;
            const r1 = 34 + prog * 22 - Math.abs(i) * 4;
            ctx.beginPath();
            ctx.moveTo(sp.x + Math.cos(a) * r0, sp.y + Math.sin(a) * r0);
            ctx.lineTo(sp.x + Math.cos(a) * r1, sp.y + Math.sin(a) * r1);
            ctx.stroke();
          }
        }
        // 魔法は煌めき: 中心の周りに小さな星 (4 点) を散らす。
        if (eff === "magic") {
          ctx.fillStyle = "#7df9ff";
          for (let i = 0; i < 4; i++) {
            const a = (i / 4) * Math.PI * 2 + prog * 0.8;
            const r = 14 + prog * 22;
            ctx.beginPath();
            ctx.arc(sp.x + Math.cos(a) * r, sp.y + Math.sin(a) * r, 3, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        // V-E32: 斬撃は三日月だけ (中心の白い円は描かない)。
        if (eff !== "slash") {
          ctx.fillStyle = eff === "flame" ? "#ff8c1a" : eff === "darkness" ? "#2a0a4a" : eff === "rage" ? "#ff4040" : "#ffffff";
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, sp.big ? 16 : 10, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      drawFx();
      // 頭上の名前ラベルは本家にないので描かない。識別は頭上の三角マーカー
      // (プレイヤー色) と HUD の名前色で行う。
      ctx.restore();
      // KO スプラッシュ (画面固定。CAMERA §33 / C10) と KO 種別オーバーレイ (Star / Screen)。
      drawKoSplashScreen(scale, cx, cy);
      drawKoKindOverlay(ctx, m, scale, cx, cy, COLORS);
      // 復帰台 (V-RP1。画面固定): platformT > 0 の間、キャラの足元に金色の台を描く。
      // ラストストック (stocks 0) ではエンジンが platformT を立てないため出ない。
      for (const f of m.fighters) {
        if (f.platformT <= 0 || f.stocks <= 0) continue;
        const dy = platformDyFor(f, m.time);
        const fx = f.x + f.w / 2;
        const fy = f.y + f.h + dy;
        const sx = (fx - cx) * scale + STAGE_W / 2;
        const sy = (fy - cy) * scale + STAGE_H / 2;
        drawRevivalPlatform(ctx, sx, sy, 120 * scale, f.platformT / 5.0, COLORS[f.id - 1]);
      }
      // スペシャルズーム青背景 / フィニッシュズーム赤背景 (C2・C9。画面固定)。
      // 本家 (SmashWiki "Special Zoom" + 実機スクリーンショット): 着弾点を中心と
      // した放射状のバースト (中心は黄白の稲妻、縁は深い赤/青)。旧実装の色ベタ
      // 塗り (青 alpha 0.12 / 赤 alpha 0.15) では本家の激しさが出ないため
      // drawZoomBurst (fighterRenderer3d.ts) に置き換えた。
      if (szOn && sz) {
        const sx = (sz.x - cx) * scale + STAGE_W / 2;
        const sy = (sz.y - cy) * scale + STAGE_H / 2;
        drawZoomBurst(ctx, sx, sy, STAGE_W, STAGE_H, Math.min(1, sz.t / 0.35), "blue");
      }
      if (fzOn && fz) {
        const fx = (fz.x - cx) * scale + STAGE_W / 2;
        const fy = (fz.y - cy) * scale + STAGE_H / 2;
        drawZoomBurst(ctx, fx, fy, STAGE_W, STAGE_H, Math.min(1, fz.t / 0.5), "red");
      }
      // 画面外ルーペ (画面外のファイター。画面固定。CAMERA §33 / C3・C4)。
      const loupeBlast = getStageCached(m.stageId).blast;
      for (let li = 0; li < m.fighters.length; li++) {
        const lf = m.fighters[li];
        drawOffscreenLoupe(ctx, lf, COLORS[li], m.time, scale, cx, cy, loupeBlast, m.blastLineScale ?? m.blastScale, m.staminaHp);
      }
      // レーダー (CAMERA §33 / C3) と画面外アイテムマーカー (CAMERA §33 / C19)。
      drawRadar(ctx, m, scale, cx, cy, COLORS, radarSizeRef.current);
      for (const c of m.crownItems ?? []) drawOffscreenItemMarker(ctx, c.x, c.y, "#ffd60a", scale, cx, cy);
      for (const g of m.gyroItems ?? []) drawOffscreenItemMarker(ctx, g.x, g.y, "#c8ccd4", scale, cx, cy);
      for (const b of m.bombItems ?? []) drawOffscreenItemMarker(ctx, b.x, b.y, "#141226", scale, cx, cy);
      if (m.bobOmb) drawOffscreenItemMarker(ctx, m.bobOmb.x, m.bobOmb.y, "#222222", scale, cx, cy);
      // パリィの暗転 (V-P1): パリィ中は画面全体が暗くなる (白フラッシュではない)。
      const parryT = Math.max(m.fighters[0]?.parryFlash ?? 0, m.fighters[1]?.parryFlash ?? 0);
      if (parryT > 0) {
        ctx.save();
        ctx.globalAlpha = (parryT / 0.4) * 0.4;
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, STAGE_W, STAGE_H);
        ctx.restore();
      }

      // 画面フラッシュ (KO 時の白い閃光。画面固定)。
      if (flashRef.current > 0.02) {
        const a = flashRef.current * 0.5;
        const g = ctx.createRadialGradient(STAGE_W / 2, STAGE_H / 2, 80, STAGE_W / 2, STAGE_H / 2, 900);
        g.addColorStop(0, `rgba(255,255,255,${a})`);
        g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, STAGE_W, STAGE_H);
        // 減衰は dt ベース (C6。旧 0.86/フレーム ≒ 9.05/秒)。
        flashRef.current *= Math.exp(-dtS * 9.05);
      }
      // サドンデス: ブラスト縮小に比例して画面の四辺が閉じていく + バナー (画面固定)。
      drawSuddenDeathVignette(ctx, m.suddenDeath, m.blastScale, m.over, m.time);
      // V-0106-1-R: つかみ中の操作ヒントは本家にないため表示しない
      // (投げ・パンメルの入力はわざリストに記載)。旧表示は 2026-11-21 に削除。
      // PERF (重さ対策 2026-12-07): エフェクト配列の上限。乱闘の多段ヒットで
      // 火花・ダメージ数字が際限なく増えると描画パスが膨らむため、古いものから
      // 切り捨てる。通常プレイでは上限に届かず見た目は変わらない (Game と同じ値)。
      if (sparkRef.current.length > 160) sparkRef.current.splice(0, sparkRef.current.length - 160);
      if (popRef.current.length > 32) popRef.current.splice(0, popRef.current.length - 32);
      if (ringRef.current.length > 16) ringRef.current.splice(0, ringRef.current.length - 16);
      if (koSplashRef.current.length > 8) koSplashRef.current.splice(0, koSplashRef.current.length - 8);
    };
    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, [phase, mySlot]);

  // P0-G: ロビーでは全キャラのレンダーをプリロードしない (旧 §45 の
  // マウント時全プリロードは削除済み。15枚・計4.1MB)。
  // 選択画面のセルはベクター描画のフォールバック (色ドット) で表示し、
  // 選んだキャラだけ selectOnlineChar で読み込む。対戦相手の分は
  // onState で fighter:start 後の初回スナップショット時に読み込む。
  // V-H23: 被弾時のメーター振動 (999% では振動しない。本家の条件を再現)。
  // Web Animations API でチップだけを揺らす (再マウントしないため FighterRenderThumb の再描画なし)。
  const chip1Ref = useRef<HTMLDivElement | null>(null);
  const chip2Ref = useRef<HTMLDivElement | null>(null);
  const prevDmgRef = useRef<[number, number]>([0, 0]);
  useEffect(() => {
    const d1 = hud?.p1.damage ?? 0;
    const d2 = hud?.p2.damage ?? 0;
    const [pd1, pd2] = prevDmgRef.current;
    prevDmgRef.current = [d1, d2];
    const shake = (el: HTMLDivElement | null, dmg: number) => {
      if (!el || dmg >= 999) return;
      el.animate(
        [{ transform: "translateX(0)" }, { transform: "translateX(-5px)" }, { transform: "translateX(4px)" }, { transform: "translateX(-2px)" }, { transform: "translateX(0)" }],
        { duration: 300, easing: "ease-out" },
      );
    };
    if (d1 > pd1) shake(chip1Ref.current, d1);
    if (d2 > pd2) shake(chip2Ref.current, d2);
  }, [hud?.p1?.damage, hud?.p2?.damage]);

  // リザルトの段階表示 (138 / V-T3c): 0 = GAME!/TIME! + 勝利！ → 1 = 勝利ポーズ → 2 = パネル。
  // V-K4: 英語版の本家に「GAME SET!」の段階はないため削除。段階 1 以降は Enter で進める
  // (自動送りは 0→1 の 1 秒だけ)。
  // R-P1-2: 再表示 (終了済みの試合への再参加) のときは段階表示を飛ばしてパネルを即表示する。
  useEffect(() => {
    if (phase !== "result") return;
    if (resultRedisplay) { setResultStage(2); return; }
    setResultStage(0);
    setVictoryPoseIdx(0);
    const t1 = setTimeout(() => setResultStage(1), 1000);
    return () => clearTimeout(t1);
  }, [phase, resultRedisplay]);
  // R-P1-6: リマッチの受付期限のカウントダウン (結果画面の間だけ 1 秒ごとに更新)。
  // 期限切れで待機・申し込み受け付けを解除する (サーバーは部屋を掃除するため、
  // このまま待っても相手の返答は届かない)。
  useEffect(() => {
    if (phase !== "result") return;
    const t = setInterval(() => {
      const d = rematchDeadlineRef.current;
      if (d == null) return;
      const remain = Math.max(0, Math.ceil((d - Date.now()) / 1000));
      setRematchRemainSec((prev) => (prev === remain ? prev : remain));
      if (remain <= 0) {
        rematchDeadlineRef.current = null;
        setRematchExpired(true);
        if (rematchStateRef.current === "waiting" || rematchStateRef.current === "prompt") {
          setRematchState("idle");
          setRematchFrom("");
          resetPickFlowResult();
          setError("リマッチの期限が切れました。相手からの返答がありませんでした。ロビーに戻ってください。");
        }
      }
    }, 1000);
    return () => clearInterval(t);
  }, [phase]);
  // 196L: 勝利時の紙吹雪を生成する (段階 1 以降で描画。ClickerGame と同じ 12 枚・約 2 秒)。
  useEffect(() => {
    if (phase !== "result") {
      setResultConfetti([]);
      return;
    }
    const colors = ["#fbbf24", "#f59e0b", "#a78bfa", "#34d399", "#f472b6", "#38bdf8", "#facc15"];
    const pieces = Array.from({ length: 12 }, (_, i) => ({
      id: ++resultConfettiIdRef.current,
      left: Math.random() * 100,
      delay: Math.random() * 0.3,
      dur: 0.9 + Math.random() * 0.8,
      color: colors[i % colors.length],
      size: 6 + Math.random() * 8,
    }));
    setResultConfetti(pieces);
    const t = setTimeout(() => setResultConfetti([]), 3000);
    return () => clearTimeout(t);
  }, [phase]);

  // V-2417-NEW1: ポーズ中の自動再開までの残り秒数を 1 秒ごとに更新する
  // (untilMs はサーバーが fighter:paused に載せる自動再開の期限)。
  useEffect(() => {
    if (!pauseInfo || pauseInfo.untilMs == null) { setPauseRemainSec(null); return; }
    const update = () => setPauseRemainSec(Math.max(0, Math.ceil((pauseInfo.untilMs as number) - Date.now()) / 1000));
    update();
    const t = setInterval(update, 1000);
    return () => clearInterval(t);
  }, [pauseInfo]);

  // キーボード入力: 対戦中だけ有効。
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      // V-2417-NEW1: Esc でポーズのトグル (本家の + ボタン相当)。入力欄では
      // 効かない。ヘルプ/技表モーダルが開いているときは Esc でモーダルを閉じる。
      if (e.code === "Escape" && phaseRef.current === "fight") {
        const target = e.target as HTMLElement | null;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
        e.preventDefault();
        if (!e.repeat) {
          if (showHelpRef.current || showMovesRef.current) { setShowHelp(false); setShowMoves(false); }
          else toggleOnlinePause();
        }
        return;
      }
      if (phaseRef.current !== "fight") return;
      // O-COOP: 協力プレイ中は 2人目 (同じ端末) のキーも拾う
      // (FighterGame の P2 配置: 矢印キー移動・Enter シールドなど)。
      const p2 = coopKeyMapRef.current;
      if (p2 && coopActiveRef.current) {
        const p2Codes = [p2.left, p2.right, p2.jump, p2.up, p2.shield, p2.attack, p2.special, p2.grab, p2.taunt, p2.down];
        if (p2Codes.includes(e.code)) {
          const target = e.target as HTMLElement | null;
          if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
          e.preventDefault();
          if (!e.repeat) {
            if ([p2.jump, p2.attack, p2.shield, p2.special, p2.grab, p2.taunt].includes(e.code)) coopEdgeRef.current.add(e.code);
            coopKeysRef.current.add(e.code);
          }
          return;
        }
      }
      // O-NEW92: キーボード Cスティック (ローカルと共通の設定。既定は
      // テンキー 8/2/4/6)。GAME_KEYS には含まれないため、ここで別途受け付ける。
      // 短タップも拾えるよう、ローカルの E-INPUT1 と同じくエッジにも入れる。
      const cstickCodes = (() => {
        try {
          const cs = loadFighterKeyConfig().cstick;
          return [cs.up, cs.down, cs.left, cs.right];
        } catch { return [] as string[]; }
      })();
      if (!GAME_KEYS.includes(e.code) && !cstickCodes.includes(e.code)) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      e.preventDefault();
      if (!e.repeat) {
        if (KEY_JUMP.includes(e.code) || KEY_ATTACK.includes(e.code) || KEY_SHIELD.includes(e.code)
          || KEY_SPECIAL.includes(e.code) || KEY_GRAB.includes(e.code) || KEY_TAUNT.includes(e.code)
          || cstickCodes.includes(e.code)) edgeRef.current.add(e.code);
        keysRef.current.add(e.code);
      }
    };
    const up = (e: KeyboardEvent) => {
      keysRef.current.delete(e.code);
      coopKeysRef.current.delete(e.code);
    };
    // ウィンドウからフォーカスが外れたら押下中のキーを全解除する
    // (Alt+Tab などで離れたままキーが刺さりっぱなしになるのを防ぐ)。
    const blur = () => {
      keysRef.current.clear();
      edgeRef.current.clear();
      coopKeysRef.current.clear();
      coopEdgeRef.current.clear();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  // 入力送信ループ (60Hz)。押した瞬間だけの入力は edge で 1 回だけ送る。
  useEffect(() => {
    if (phase !== "fight") return;
    // C-CTL-PAD: Cスティックのモードはローカルと共通の設定。試合開始時に読み直す。
    const cstickCfg = loadFighterKeyConfig().cstick;
    const timer = setInterval(() => {
      // N-ARENA: 観戦中は入力を一切送らない (fighterNet.sendInput の
      // ガードと二重の防御。タッチ・パッドもここで止まる)。
      if (spectatingRef.current) return;
      const keys = keysRef.current;
      const edges = edgeRef.current;
      const touch = touchRef.current;
      const has = (list: string[]) => list.some((c) => keys.has(c) || edges.has(c));
      // コントローラー (未接続なら常に無入力。キーボードと同じ FighterInput を送る)。
      const pad = readPadInput(padMappingRef.current);
      // V-2417-NEW1: コントローラーの Start ボタン (pause 割り当て。既定 9番) の
      // 立ち上がりでポーズをトグルする (本家の + ボタン相当)。
      if (pad.pause && !padPausePrevRef.current) toggleOnlinePause();
      padPausePrevRef.current = pad.pause;
      const input: FighterInput = {
        left: has(KEY_LEFT) || touch.left || pad.input.left,
        right: has(KEY_RIGHT) || touch.right || pad.input.right,
        jump: has(KEY_JUMP) || touch.jump || pad.input.jump,
        attack: has(KEY_ATTACK) || touch.attack || pad.input.attack,
        down: has(KEY_DOWN) || touch.down || pad.input.down,
        shield: has(KEY_SHIELD) || touch.shield || pad.input.shield,
        up: has(KEY_UP) || touch.up || pad.input.up,
        special: has(KEY_SPECIAL) || touch.special || pad.input.special,
        grab: has(KEY_GRAB) || touch.grab || pad.input.grab,
        taunt: has(KEY_TAUNT) || touch.taunt || pad.input.taunt,
        // S-2106-24: すり抜け降りの感度用 (ゲームパッドの stickY)。
        // S-2106-18: カズヤの挑発方向。tauntDir はネット送信に含める
        // (fighterNet.ts の 12 ビットパックのビット 10-11。古いクライアント・
        // サーバーは上位ビットを無視し、エンジン側は side フォールバックで動く)。
        // stickY はローカルでだけ使う (ネット送信には含めない)。
        stickY: pad.input.stickY,
        tauntDir: (has(KEY_UP) || touch.up || pad.input.up) ? "up" : (has(KEY_DOWN) || touch.down || pad.input.down) ? "down" : "side",
      };
      // O-NEW92: キーボード Cスティック (ローカルと同じ挙動・同じモード)。
      // E-INPUT1: Cスティックの短タップもエッジで拾う (エッジがあるときだけ
      // 合成する。FighterGame の readInputs と同じ)。ローカルと同じ順
      // (キーボード→パッド) で重ねる。送るのは方向＋アクションに展開した
      // FighterInput のため、ネット送信形式は変わらない。
      const keysForCStick = edges.size > 0 ? new Set([...keys, ...edges]) : keys;
      applyKeyboardCStickInput(input, keysForCStick, cstickCfg, kbCstickRef.current, performance.now() / 1000);
      // C-CTL-PAD: パッドの Cスティック (右スティック) も同じモード・
      // 同じ受付で重ねる。キーボードとパッドで重複入力にはならない
      // (それぞれ別の CStickState で受付し、方向＋アクションへの展開だけ
      // FighterInput に OR する。両方同時に倒した場合は両方の方向が出るが、
      // ローカルでも同じ)。
      applyCStickDir(input, pad.cstickDir, cstickCfg, cstickRef.current, performance.now() / 1000);
      edges.clear();
      // 押した瞬間だけの入力はここで消す。攻撃は押し続けてスマッシュをためるため
      // ホールドのまま残す (キーボードと同じ挙動)。
      // ジャンプはホールド式 (押し続けるとフルホップ、3F以内に離すと小ジャンプ)。
      touch.special = false;
      touch.grab = false;
      touch.taunt = false;
      // O-COOP: 協力プレイ中は 2人目 (同じ端末) の入力も作って fighterNet に
      // 渡す (bits2 として送る。タッチ・パッドは 1人目専用で 2人目は
      // キーボードのみ)。協力でないときは null に戻す。
      if (coopActiveRef.current && coopKeyMapRef.current) {
        const p2 = coopKeyMapRef.current;
        const keys2 = coopKeysRef.current;
        const edges2 = coopEdgeRef.current;
        const has2 = (c: string) => keys2.has(c) || edges2.has(c);
        setCoopInput({
          left: has2(p2.left), right: has2(p2.right), jump: has2(p2.jump),
          attack: has2(p2.attack), down: has2(p2.down), shield: has2(p2.shield),
          up: has2(p2.up), special: has2(p2.special), grab: has2(p2.grab), taunt: has2(p2.taunt),
          tauntDir: has2(p2.up) ? "up" : has2(p2.down) ? "down" : "side",
        });
        edges2.clear();
      } else {
        setCoopInput(null);
      }
      // O-PREDICT: 入力を推定ティック付きで記録する（予測シミュレーション用）。
      if (predictEnabledRef.current && currSnapRef.current) {
        const estTick = Math.floor(estimatePredictTick(currSnapRef.current.tick, currSnapRef.current.at, performance.now(), predictRttRef.current));
        recordPredictInput(predictInputsRef.current, estTick, input);
      }
      sendInput(input);
    }, 1000 / 60);
    return () => clearInterval(timer);
  }, [phase]);

  // P0-G: ロビーでキャラを選んだ瞬間に、そのキャラのレンダーだけ読み込む。
  // 読み込み完了時にロビーを再描画して顔サムネイルを出す (選択セルは
  // load=false のため自力では再描画しない)。選んでいない14キャラは読まない。
  // N-QP-CHARLOCK: クイックプレイ待機中はキャラ選択を無効化する
  // (本家は待機中にキャラを変える操作がない)。
  const selectOnlineChar = (id: CharacterId) => {
    if (qpStatus) return;
    setCharId(id);
    // フレーム読み込み班 (2026-11-24): キャラ選択の確定時点でフレームの
    // プリロードを開始する。試合開始時の猶予だけでは全技の先頭コマを
    // 読み切れないため (選択画面に留まる時間が猶予になる)。
    preloadFighterFrames(id);
    // O-SFX: キャラ決定の音。
    playOnlineSfx("select");
    const img = loadFighterRender(id);
    if (img && img.naturalWidth === 0) {
      const onDone = () => setLobbyRenderTick((t) => t + 1);
      img.addEventListener("load", onDone, { once: true });
      img.addEventListener("error", onDone, { once: true });
    }
  };

  // O-SFX: セレクト画面のカーソル音 (ホバー先が変わったときだけ)。
  const hoverOnlineChar = (id: CharacterId) => {
    setHoverChar(id);
    if (lastHoverCharRef.current !== id) {
      lastHoverCharRef.current = id;
      playOnlineSfx("cursor");
    }
  };

  // P0-H: サーバーからの切断ペナルティ情報 (警告 / 利用停止期限) を拾う。
  // warning は ok でも付く場合があり、suspendedUntil は利用停止の拒否時に付く。
  // N-WARN-TIMING: ロビー表示時・モード選択時にも見せるため localStorage に
  // 保存する (マウント時に復元する。期限切れなら破棄)。
  const applyPenaltyAck = (res: FighterAck) => {
    if (res.warning || typeof res.suspendedUntil === "number") {
      // O-GRIEF: 利用停止の理由が放置・自滅のときは表示文言を変える。
      const next = { warning: res.warning, suspendedUntil: res.suspendedUntil, grief: res.grief === true || res.griefWarning === true };
      setPenalty(next);
      try { window.localStorage.setItem("xcord:fighter:penalty", JSON.stringify(next)); } catch { /* ignore */ }
    } else {
      setPenalty(null);
      try { window.localStorage.removeItem("xcord:fighter:penalty"); } catch { /* ignore */ }
    }
  };

  // P1-1: 自分のキャラ別レート (無いキャラは未プレイで表示しない)。
  const ratingOf = (id: CharacterId): number | null => {
    const r = myRatings?.find((x) => x.charId === id);
    return r ? r.rating : null;
  };

  // O-ELITE-UI: そのキャラがエリート解放かどうか (fighter:ratings の応答に載る)。
  const eliteOf = (id: CharacterId): boolean => {
    const r = myRatings?.find((x) => x.charId === id);
    return r?.elite === true;
  };

  // P1-1: クイックプレイのキューに入る (選んだキャラとルールで探す)。
  // O-NEW94: 特定ステージの希望は送らない (本家は形式希望のみ。qpStageForm
  // で送る)。stageWishes には [] を渡す (旧形式の希望はサーバーが無視する)。
  // O-QOFF: ルールおまかせのときはルールを送らず、相手のルールで対戦する。
  // O-RULE: クイックプレイのルールは本家の範囲 (qpStocks/qpTimeLimit)。
  const handleQuickplay = async () => {
    if (!connected) { setError("接続が必要です。ログアウト→ログインし直すと直ることがあります。"); return; }
    setError(null);
    setBusy(true);
    // N-FFA-UI / N-QP-FSITEM / N-QP-TEAM: 希望人数・FSメーター・アイテム・チーム戦も送る。
    // O-COOP: 協力プレイ (4人チーム戦) のときは相方のキャラも送る
    // (サーバー対応前は無視され、ソロ扱いになる)。
    const res = await joinQuickplay(charId, qpStocks, qpTimeLimit, [], onlineRuleAny, myColor, qpStaminaHp, qpStageForm, qpPlayerCount, qpFsMeterOn, qpItemsOn, qpTeamMode, onlineCoop && qpTeamMode && qpPlayerCount === 4 ? coopCharId : undefined, qpLaunchRate, qpHazardsOn, qpHandicaps, qpUnderdogBoost, qpMode);
    setBusy(false);
    applyPenaltyAck(res);
    if (res.ok && res.queued) {
      setQpStatus({ waitSec: 0, allowedDiff: res.allowedDiff ?? 200, elite: res.elite === true });
    }
  };

  const handleQuickplayCancel = async () => {
    await cancelQuickplay().catch(() => {});
    setQpStatus(null);
  };

  // N-WARN-TIMING2: 利用停止ゲートを手動で再照会する (ロビーの「更新」ボタン用。
  // サーバーは 6秒に1回まで。失敗時は表示を変えない)。
  const refreshGateInfo = () => {
    queryPenaltyGate().then((g) => {
      if (g.ok) setGateInfo({ blocked: g.blocked === true, warning: g.warning === true, warningText: g.warningText ?? null, suspendedUntil: g.suspendedUntil ?? null, suspendReason: g.suspendReason ?? null, disconnects: g.disconnects ?? 0, griefs: g.griefs ?? 0 });
    }).catch(() => {});
  };

  // N-REPLAY-ONL: 保存したオンラインリプレイの再生を開始する。スナップショットを
  // stateRef に流し込み、既存のキャンバス描画で再生する (phase "replay")。
  const startOnlineReplay = (entry: OnlineReplayEntry) => {
    if (entry.frames.length === 0) return;
    setOnlineReplay(entry);
    setReplayT(0);
    setReplayPlaying(true);
    setPhase("replay");
  };
  // N-REPLAY-ONL2-2: 取得済みの入力フレーム + 設定から v2 JSON を組み立てる
  // (ダウンロード・共有アップロードの共通土台)。config が無い旧サーバー
  // では v1 形 (meta + 既定値) になる。
  const buildInputReplayData = (frames: InputReplayFrame[], config: FighterReplayConfig | null): InputReplayData | null => {
    const meta = replayMatchRef.current;
    const total = frames.reduce((s, f) => s + (typeof f.n === "number" ? f.n : 0), 0);
    if (config) {
      return normalizeInputReplayData({ version: "online-input-v2", matchId: meta?.matchId ?? "", ...config, total, truncated: replayTruncated, frames });
    }
    const players = (meta?.chars ?? []).map((c) => ({ name: c.name, charId: c.charId }));
    if (players.length < 2) return null;
    return normalizeInputReplayData({ version: "online-input-v1", matchId: meta?.matchId ?? "", stageId: meta?.stageId ?? "", players, stocks: 3, timeLimit: 0, staminaHp: 0, fsMeterOn: false, itemsOn: false, teamMode: false, teamAttack: false, launchRate: 1, hazardsOn: true, tapJump: true, stickSensitivity: 1, matchSeed: 0, total, truncated: replayTruncated, frames });
  };
  // N-REPLAY-ONL2-2: 今の対戦の入力データをサーバーから取る (2〜8人対戦を記録)。
  // ファイル保存はしない (ダウンロード・アップロードの共通土台)。
  const fetchInputReplayData = async (): Promise<InputReplayData | null> => {
    const res = await fetchMatchReplayInputs();
    if (!res.ok || !res.frames) {
      setError(res.error === "no-replay" ? "この試合の入力データは記録されていません（2〜8人対戦を記録します）。" : "入力データを取得できませんでした。もう一度試してください。");
      return null;
    }
    if (res.frames.length === 0) {
      setError("この試合の入力データは記録されていません（サーバー側の記録がまだ有効になっていません）。");
      return null;
    }
    setReplayInputFrames(res.frames);
    setReplayTruncated(res.truncated === true);
    replayConfigRef.current = res.config ?? null;
    return buildInputReplayData(res.frames, res.config ?? null);
  };
  // N-REPLAY-ONL2: 今の対戦の入力データをサーバーから取って JSON で保存する
  // (v2: 試合設定つき。相手に渡せば同じ試合を 1F 単位で再生できる)。
  // サーバーは試合終了後もしばらく状態を保つが、部屋を抜けると取れなくなる
  // ため、結果画面で押すこと。2〜8人対戦を記録する。
  const downloadOnlineReplayInputs = async () => {
    if (downloadingReplayInputs) return;
    setDownloadingReplayInputs(true);
    try {
      const data = await fetchInputReplayData();
      if (!data) return;
      const meta = replayMatchRef.current;
      const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `xcord-replay-${meta?.matchId ?? "online"}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showOnlineToast("入力データを保存しました");
    } catch {
      setError("入力データの保存に失敗しました。");
    } finally {
      setDownloadingReplayInputs(false);
    }
  };
  // N-REPLAY-ONL2-2: 入力リプレイの再生タイマーを止める。
  const stopInputReplayTimer = () => {
    if (inputReplayTimerRef.current) { clearInterval(inputReplayTimerRef.current); inputReplayTimerRef.current = null; }
  };
  // N-REPLAY-ONL2-2: 入力リプレイの再生タイマーを開始する (16ms ごとに
  // speed*2 ティック。1倍速 = 120ティック/秒)。
  const startInputReplayTimer = (speed: number) => {
    stopInputReplayTimer();
    let acc = 0;
    inputReplayTimerRef.current = setInterval(() => {
      const player = inputReplayRef.current;
      if (!player) { stopInputReplayTimer(); return; }
      // N-REPLAY-ONL2-2: 決着 KO の slowmo (0.35倍) の間は送りも 0.35倍にする
      // (本家のスロー再現。stepMatch への dt 補正で slowmoT は実時間通りに
      // 減るため、42ティック・1.0秒で slowmo が終わるのも本家通り)。
      acc += speed * 2 * (player.state.slowmoT > 0 ? 0.35 : 1);
      let advanced = 0;
      while (acc >= 1) {
        if (advanceInputReplay(player, 1) <= 0) { acc = 0; break; }
        acc -= 1;
        advanced += 1;
      }
      if (advanced > 0) {
        stateRef.current = player.state;
        // カウントダウン表示を再生中の状態に合わせる。
        const cd = countdownDisplay(player.state.countdown, player.state.goTimer);
        const n = cd === "GO!" ? null : cd;
        setCountdownNum((prev) => (prev === n ? prev : n));
        setGoFlash((prev) => (prev === (cd === "GO!") ? prev : cd === "GO!"));
        setInputReplayUi((prev) => (prev ? { ...prev, tick: player.tick } : prev));
      }
      if (player.tick >= player.totalTicks || player.state.over) {
        stopInputReplayTimer();
        setInputReplayUi((prev) => (prev ? { ...prev, playing: false } : prev));
        // N-0706-NEW8: ランダム観戦のリプレイが終わったので終了を送る
        // (プレディクションポイントの結果を受け取る)。通常のリプレイでは
        // specReplayId が無いため何もしない。
        void finishSpecReplayOnce();
      }
    }, 16);
  };
  // N-2306-NEW6: リプレイカメラを更新する (state と描画側の ref を両方更新)。
  const updateReplayCam = (next: ReplayCamera) => {
    replayCamRef.current = next;
    setReplayCam(next);
  };

  // N-REPLAY-ONL2-2: 入力リプレイの再生を開始する (phase "input-replay")。
  // 記録と同じ設定の試合を作り直し、入力を 1F 単位で流し込む。既存の
  // キャンバス描画で再生する (stateRef に流し込む)。
  const startInputReplay = (raw: unknown, title: string) => {
    if (!isValidInputReplayData(raw)) { setError("このファイルは入力リプレイではありません。"); return; }
    const data = normalizeInputReplayData(raw, replayMatchRef.current ? { stageId: replayMatchRef.current.stageId, chars: replayMatchRef.current.chars } : undefined);
    const player = createInputReplayPlayer(data);
    inputReplayReturnRef.current = phaseRef.current === "result" ? "result" : "lobby";
    stopInputReplayTimer();
    inputReplayRef.current = player;
    stateRef.current = player.state;
    prevSnapRef.current = null;
    currSnapRef.current = null;
    displayRef.current = null;
    setCountdownNum(null);
    setGoFlash(false);
    clearSuddenDeathBanner();
    setInputReplayUi({ tick: 0, totalTicks: player.totalTicks, playing: true, speed: 1, error: data.version === "online-input-v1" ? "設定が無い古い形式のため、再現が近似になる場合があります。" : null, title });
    // N-2306-NEW6: リプレイ開始時はカメラを初期状態に戻す。
    updateReplayCam(resetReplayCamera());
    setPhase("input-replay");
    startInputReplayTimer(1);
  };
  // N-REPLAY-ONL2-2: 入力リプレイの 1F コマ送り (進む/戻る)。戻るときは
  // 直前のチェックポイント (600ティックごと) から再現し直す。
  const stepInputReplay = (dir: 1 | -1) => {
    const player = inputReplayRef.current;
    if (!player) return;
    stopInputReplayTimer();
    setInputReplayUi((prev) => (prev ? { ...prev, playing: false } : prev));
    if (dir > 0) advanceInputReplay(player, 1);
    else seekInputReplay(player, player.tick - 1);
    stateRef.current = player.state;
    setInputReplayUi((prev) => (prev ? { ...prev, tick: player.tick } : prev));
  };
  // N-REPLAY-ONL2-2: 入力リプレイを指定ティックへシークする。
  const seekInputReplayUi = (tick: number) => {
    const player = inputReplayRef.current;
    if (!player) return;
    seekInputReplay(player, tick);
    stateRef.current = player.state;
    setInputReplayUi((prev) => (prev ? { ...prev, tick: player.tick } : prev));
  };
  // N-REPLAY-ONL2-2: 入力リプレイを閉じる (結果画面 or ロビーへ戻る)。
  const closeInputReplay = () => {
    stopInputReplayTimer();
    inputReplayRef.current = null;
    setInputReplayUi(null);
    // N-0706-NEW8: ランダム観戦を途中で閉じた場合は終了を送らない
    // (ポイントは最後まで観たときだけ)。観戦状態だけ捨てる。
    setSpecReplayId(null);
    setSpecPlayers([]);
    setSpecPredicted(null);
    setSpecPredictedSecond(null);
    setSpecResult(null);
    specFinishSentRef.current = false;
    // N-2306-NEW6: リプレイを閉じるときもカメラを初期状態に戻す。
    updateReplayCam(resetReplayCamera());
    prevSnapRef.current = null;
    currSnapRef.current = null;
    displayRef.current = null;
    setPhase(inputReplayReturnRef.current);
  };
  // N-REPLAY-ONL2-2: 入力リプレイの再生・一時停止を切り替える。
  const toggleInputReplayPlaying = () => {
    const ui = inputReplayUi;
    if (!ui) return;
    if (ui.playing) {
      stopInputReplayTimer();
      setInputReplayUi({ ...ui, playing: false });
    } else {
      setInputReplayUi({ ...ui, playing: true });
      startInputReplayTimer(ui.speed);
    }
  };
  // N-REPLAY-ONL2-2: 入力リプレイの再生速度を変える。
  const setInputReplaySpeed = (speed: number) => {
    const ui = inputReplayUi;
    if (!ui) return;
    if (ui.playing) startInputReplayTimer(speed);
    setInputReplayUi({ ...ui, speed });
  };
  // N-REPLAY-ONL2-2: リプレイファイル (JSON) を読み込んで再生する。
  const onInputReplayFile = async (file: File | undefined | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      startInputReplay(parsed, file.name.replace(/\.json$/i, ""));
    } catch {
      setError("リプレイファイルを読めませんでした。");
    }
  };
  // N-REPLAY-ONL2-2: 今の対戦の入力データを共有リプレイへアップロードする。
  const uploadInputReplay = async () => {
    if (uploadingReplay) return;
    setUploadingReplay(true);
    try {
      let data: InputReplayData | null = null;
      if (replayInputFrames && replayInputFrames.length > 0) {
        data = buildInputReplayData(replayInputFrames, replayConfigRef.current);
      } else {
        data = await fetchInputReplayData();
      }
      if (!data) return;
      const res = await uploadFighterReplay(data);
      if (!res.ok || !res.id) { setError("共有へのアップロードに失敗しました。"); return; }
      setUploadedReplayId(res.id);
      showOnlineToast("共有リプレイにアップロードしました");
      void loadSharedReplays();
    } finally {
      setUploadingReplay(false);
    }
  };
  // N-REPLAY-ONL2-2: 共有リプレイの一覧を取る。
  const loadSharedReplays = async () => {
    const res = await fetchSharedReplayList();
    if (res.ok && res.entries) setSharedReplays(res.entries);
  };
  // N-REPLAY-ONL2-2: 共有リプレイを ID で開いて再生する。
  const openSharedReplay = async (id: string) => {
    const res = await fetchSharedReplayById(id);
    if (!res.ok || !res.data) { setError("共有リプレイを開けませんでした。"); return; }
    startInputReplay(res.data, `共有リプレイ ${id.slice(0, 8)}`);
  };
  // N-REPLAY-ONL2-2: 自分が上げた共有リプレイを削除する。
  const removeSharedReplay = async (id: string) => {
    const res = await deleteSharedReplay(id);
    if (res.ok) {
      setSharedReplays((prev) => (prev ?? []).filter((e) => e.id !== id));
      showOnlineToast("共有リプレイを削除しました");
    } else {
      setError("削除に失敗しました。");
    }
  };
  // N-REPLAY-ONL2: スナップショットリプレイのコマ送り (1コマ = 次/前の
  // スナップショット。5Hz サンプリングのため 1コマは約 0.1秒)。
  // 送るときは一時停止する。
  const stepReplayFrame = (dir: 1 | -1) => {
    if (!onlineReplay || onlineReplay.frames.length === 0) return;
    setReplayPlaying(false);
    setReplayT((prev) => {
      const frames = onlineReplay.frames;
      let idx = 0;
      for (let i = 0; i < frames.length; i++) {
        if (frames[i].t <= prev) idx = i;
        else break;
      }
      const next = frames[Math.max(0, Math.min(frames.length - 1, idx + dir))];
      return next ? next.t : prev;
    });
  };
  // N-REPLAY-ONL: リプレイ再生の進行 (phase "replay" の間だけ 60Hz で進める)。
  useEffect(() => {
    if (phase !== "replay" || !onlineReplay || !replayPlaying) return;
    const timer = setInterval(() => {
      setReplayT((prev) => {
        const last = onlineReplay.frames[onlineReplay.frames.length - 1]?.t ?? 0;
        const next = prev + (1 / 60) * replaySpeed;
        return next >= last ? last : next;
      });
    }, 1000 / 60);
    return () => clearInterval(timer);
  }, [phase, onlineReplay, replayPlaying, replaySpeed]);
  // N-REPLAY-ONL: リプレイが最後まで進んだら停止する。
  useEffect(() => {
    if (phase !== "replay" || !onlineReplay || !replayPlaying) return;
    const last = onlineReplay.frames[onlineReplay.frames.length - 1]?.t ?? 0;
    if (replayT >= last) setReplayPlaying(false);
  }, [phase, onlineReplay, replayPlaying, replayT]);
  // N-REPLAY-ONL: 再生位置のスナップショットを stateRef に流し込む。
  useEffect(() => {
    if (phase !== "replay" || !onlineReplay) return;
    const frames = onlineReplay.frames;
    let idx = 0;
    for (let i = 0; i < frames.length; i++) {
      if (frames[i].t <= replayT) idx = i;
      else break;
    }
    const frame = frames[idx];
    if (!frame) return;
    const base = stateRef.current;
    if (!base) return;
    // スナップショットの位置・ダメージ・ストック・接地を反映する (描画用)。
    const next = { ...base, fighters: base.fighters.map((f, i) => {
      const p = frame.p[i];
      if (!p) return f;
      return { ...f, x: p[0] - f.w / 2, y: p[1] - f.h / 2, damage: p[2], stocks: p[3], grounded: p[4] };
    }) };
    stateRef.current = next;
  }, [phase, onlineReplay, replayT]);

  // V-2417-NEW1: ポーズ要求の可否 (本家の制限 + xcord独自の安全策)。
  // - 部屋のルールが OFF なら不可 / カウントダウン中は不可 / 全ストック喪失は不可 /
  //   切り札 (All-Out Attack / Supernova) 発動中は不可 / 相手の再接続待ち
  //   (サーバーが既に一時停止中) は不可。判定はサーバー側が正本で、こちらは表示用。
  //   V-2911-NEW204: ポーズ自体を禁じるのは総攻撃とスーパーノヴァの 2 技のみ
  //   (本家 Pause 頁)。それ以外の切りふだではポーズ可で、禁じられるのは
  //   ポーズ中のカメラ操作だけ (カメラ操作の無効化はポーズメニュー側で行う)。
  const pauseBlockReason = (): string | null => {
    if (phaseRef.current !== "fight") return "対戦中のみ使えます";
    if (pauseInfoRef.current) return null; // 既にポーズ中 (再開は別経路)
    if (matchPausingRef.current === false) return "この部屋ではポーズは禁止です";
    if (opponentReconnectingRef.current) return "相手の再接続待ちのためポーズできません";
    const m = stateRef.current;
    if (!m) return "対戦情報を待っています";
    if (m.over) return "試合は終了しています";
    if (m.countdown > 0) return "カウントダウン中はポーズできません";
    const my = mySlotRef.current;
    if (my && (m.fighters[my - 1]?.stocks ?? 0) <= 0) return "ストックがないためポーズできません";
    if (isPauseBlockingFinalSmashActive(m)) return "切り札（総攻撃／スーパーノヴァ）の発動中はポーズできません"; // V-2911-NEW204: 2技のみポーズ不可 (それ以外の切りふだではポーズ可)。
    return null;
  };
  // V-2417-NEW1: ポーズを要求する (入力フラグとして送信。確定は fighter:paused で受ける)。
  // 旧サーバーでは 2.5 秒でタイムアウトし、トーストで知らせる (要求自体は無害)。
  const requestOnlinePause = () => {
    const reason = pauseBlockReason();
    if (reason) { showOnlineToast(reason); return; }
    if (!requestPause()) { showOnlineToast("ポーズの送信に失敗しました。接続を確認してください。"); return; }
    pauseRequestAtRef.current = Date.now();
    if (pauseTimeoutRef.current) clearTimeout(pauseTimeoutRef.current);
    pauseTimeoutRef.current = setTimeout(() => {
      pauseTimeoutRef.current = null;
      if (!pauseInfoRef.current) showOnlineToast("ポーズできませんでした。サーバーが未対応の可能性があります。");
    }, 2500);
  };
  // V-2417-NEW1: ポーズの再開を要求する (ポーズした側・相手側のどちらでも送れる。
  // 相手がポーズしたまま戻らないときの荒らし対策。確定は fighter:resumed で受ける)。
  const requestOnlineResume = () => {
    if (!pauseInfoRef.current) return;
    if (!requestResume()) { showOnlineToast("再開の送信に失敗しました。接続を確認してください。"); return; }
    if (pauseTimeoutRef.current) clearTimeout(pauseTimeoutRef.current);
    pauseTimeoutRef.current = setTimeout(() => {
      pauseTimeoutRef.current = null;
      if (pauseInfoRef.current) showOnlineToast("再開できませんでした。接続を確認してください。");
    }, 2500);
  };
  // V-2417-NEW1: ポーズのトグル (Esc キー / コントローラーの Start ボタン用)。
  const toggleOnlinePause = () => {
    if (phaseRef.current !== "fight") return;
    if (pauseInfoRef.current) requestOnlineResume();
    else requestOnlinePause();
  };

  const handleCreate = async () => {
    if (!connected) { setError("接続が必要です。ログアウト→ログインし直すと直ることがあります。"); return; }
    setError(null);
    setBusy(true);
    // P1-3: ステージ希望も送る (参加者が来たときに両者の希望で決まる。
    // サーバー未対応なら stageId がそのまま使われる)。
    // S-CTL1: タップジャンプ・スティック感度 (作成者の設定が部屋全体に適用される)。
    // N-FFA-UI / N-HOSTSTAGE / N-QP-FSITEM / N-QP-TEAM: 人数・ステージ種別・
    // FSメーター・アイテム・チーム戦・作成者のチームも送る。
    // O-COOP-2: コード対戦でも協力プレイ (4人チーム戦のときだけ。2人目は
    // onlineCoop + coopCharId の状態をそのまま使う)。
    // V-2417-NEW1: 部屋主のポーズルール (既定 ON) も送る。
    const res = await createMatch(stageId, charId, onlineStocks, onlineTimeLimit, stageWishes, myColor, onlineStaminaHp, ctlSettings, onlinePlayerCount, { stageMode: onlineStageMode, fsMeterOn: onlineFsMeterOn, itemsOn: onlineItemsOn, teamMode: onlineTeamMode, team: joinTeam, teamAttack: onlineTeamMode && onlineTeamAttack, launchRate: onlineLaunchRate, hazardsOn: onlineHazardsOn, coopCharId: onlineCoop && onlineTeamMode && onlinePlayerCount === 4 ? coopCharId : undefined, pausing: onlinePausing, handicaps: onlineHandicaps, underdogBoost: onlineUnderdogBoost, timeBattle: onlineTimeBattle }); // S-2911-NEW154: タイム戦をサーバーへ送る。
    setBusy(false);
    applyPenaltyAck(res);
    if (res.ok && res.matchId) {
      setMatchCode(res.matchId);
      setMatchUrl(`${window.location.origin}${res.url || `/games?fighter=${res.matchId}`}`);
      setMySlot(1);
      // V-2417-NEW1: 自分の部屋のルールは作成時点で確定する
      // (fighter:start でもサーバーから同じ値が返る)。
      setMatchPausing(onlinePausing);
      // N-FFA-UI: ロビー表示の初期値 (自分だけ入っている状態。誰かが参加
      // すると fighter:lobby で更新される)。
      setLobbyPlayers({ matchId: res.matchId, players: Array.from({ length: onlinePlayerCount }, (_, i) => (i === 0 ? { slot: 1, name: "あなた" } : null)), maxPlayers: onlinePlayerCount, stageMode: onlineStageMode, teamMode: onlineTeamMode, teamAttack: onlineTeamMode && onlineTeamAttack });
      setPhase("waiting");
    }
  };

  const handleJoin = async () => {
    const code = joinCode.trim().toUpperCase();
    if (!code) { setError("コードを入力してください。"); return; }
    if (!connected) { setError("接続が必要です。ログアウト→ログインし直すと直ることがあります。"); return; }
    setError(null);
    setBusy(true);
    // P1-3: ステージ希望も送る (作成者の希望と合わせて決まる)。
    // N-HOSTSTAGE / N-QP-TEAM: 自分のステージ希望 (Choice のときの自分の希望)
    // とチームも送る。
    // O-COOP-2: コード対戦への参加でも協力プレイ (4人チーム戦のときだけ)。
    const res = await joinMatch(code, charId, stageWishes, myColor, stageId, joinTeam, onlineCoop && onlineTeamMode && onlinePlayerCount === 4 ? coopCharId : undefined);
    setBusy(false);
    applyPenaltyAck(res);
    // R-P1-2: 終了済みの試合 (コードで再参加) なら結果画面を出し直す。
    if (res.ok && res.matchId) applyJoinResult(res);
  };

  // R-1906-NEW10: 保存したルールセットの呼び出し (ローカルと共用。fighterNet.ts の loadFighterRulesets)。
  // 画面ごとにある項目だけ適用する (無い項目はその画面の既定のまま)。
  const applyRulesetToQuickplay = (r: FighterRuleset) => {
    setQpStocks(Math.max(1, Math.min(3, r.stocks)));
    setQpTimeLimit(r.timeLimit);
    setQpStaminaHp(r.staminaHp);
    if (typeof r.fsMeterOn === "boolean") setQpFsMeterOn(r.fsMeterOn);
    if (typeof r.launchRate === "number") setQpLaunchRate(r.launchRate);
    if (typeof r.hazardsOn === "boolean") setQpHazardsOn(r.hazardsOn);
    if (Array.isArray(r.handicaps)) setQpHandicaps([...r.handicaps, 0, 0].slice(0, 2));
    if (typeof r.underdogBoost === "boolean") setQpUnderdogBoost(r.underdogBoost);
  };
  const applyRulesetToArena = (r: FighterRuleset) => {
    setArenaStocks(Math.max(1, Math.min(99, r.stocks)));
    setArenaTimeLimit(r.timeLimit);
    // S-2911-NEW154: 保存したルールセットのタイム戦も復元する。
    if (typeof r.timeBattle === "boolean") setArenaTimeBattle(r.timeBattle);
    if (r.stageMode) setArenaStageMode(r.stageMode);
    if (typeof r.firstTo === "number") setArenaFirstTo(r.firstTo);
    if (Array.isArray(r.handicaps)) setArenaHandicaps([...r.handicaps, 0, 0, 0, 0].slice(0, 4));
    if (typeof r.underdogBoost === "boolean") setArenaUnderdogBoost(r.underdogBoost);
  };
  const applyRulesetToCode = (r: FighterRuleset) => {
    setOnlineStocks(Math.max(1, Math.min(99, r.stocks)));
    setOnlineTimeLimit(r.timeLimit);
    // S-2911-NEW154: 保存したルールセットのタイム戦も復元する。
    if (typeof r.timeBattle === "boolean") setOnlineTimeBattle(r.timeBattle);
    setOnlineStaminaHp(r.staminaHp);
    if (typeof r.fsMeterOn === "boolean") setOnlineFsMeterOn(r.fsMeterOn);
    if (typeof r.launchRate === "number") setOnlineLaunchRate(r.launchRate);
    if (typeof r.hazardsOn === "boolean") setOnlineHazardsOn(r.hazardsOn);
    if (r.stageMode) setOnlineStageMode(r.stageMode);
    if (Array.isArray(r.handicaps)) setOnlineHandicaps([...r.handicaps, 0, 0].slice(0, 2));
    if (typeof r.underdogBoost === "boolean") setOnlineUnderdogBoost(r.underdogBoost);
  };

  // N-ARENA: 専用部屋を作る (ホストとして参加)。ルールは作成フォームの値。
  // サーバーが未対応の場合は 8 秒でタイムアウトする (その旨を表示するだけ)。
  const handleCreateArena = async () => {
    if (!connected) { setError("接続が必要です。ログアウト→ログインし直すと直ることがあります。"); return; }
    setError(null);
    setBusy(true);
    const rules: FighterArenaRules = {
      stocks: arenaStocks, timeLimit: arenaTimeLimit, stageMode: arenaStageMode,
      // S-2911-NEW154: タイム戦 (作成時に fighter:create で送る)。
      timeBattle: arenaTimeBattle,
      firstTo: arenaFirstTo, handicaps: arenaHandicaps, underdogBoost: arenaUnderdogBoost,
      maxPlayers: arenaMaxPlayers, maxSpectators: arenaMaxSpectators,
      rotation: arenaRotation, arenaType,
      // N-0706-NEW6/NEW7: 部屋BGM・ボイス可否も作成リクエストに送る。
      bgm: arenaBgm, voiceEnabled: arenaVoiceEnabled,
      ...(arenaPassword ? { arenaPassword } : {}), stageId,
    };
    const res = await createArena(rules, { charId, stageId, color: myColor });
    setBusy(false);
    applyPenaltyAck(res);
    if (res.ok && res.matchId) {
      setArenaRules(rules);
      setIsArenaHost(true);
      setMatchCode(res.matchId);
      setMatchUrl(`${window.location.origin}${res.url || `/games?fighter=${res.matchId}`}`);
      setMySlot(1);
      setLobbyPlayers({ matchId: res.matchId, players: Array.from({ length: arenaMaxPlayers }, (_, i) => (i === 0 ? { slot: 1, name: "あなた" } : null)), maxPlayers: arenaMaxPlayers, stageMode: arenaStageMode, spectatorCount: 0, spectators: [] });
      setPhase("waiting");
    }
  };

  // N-2306-NEW1/3: アリーナの待機列・ログ・試合数・連勝数を arena-info から更新する。
  const refreshArenaMeta = async (code: string) => {
    const info = await getArenaInfo(code);
    if (!info.ok || !info.exists) return;
    if (info.waitingQueue) setArenaQueue(info.waitingQueue);
    if (info.arenaLog) setArenaLog(info.arenaLog);
    if (typeof info.arenaBattles === "number") setArenaBattles(info.arenaBattles);
    if (info.arenaStreaks) setArenaStreaks(info.arenaStreaks);
    if (info.rotation) setArenaRotation(info.rotation);
    if (info.arenaType) setArenaType(info.arenaType);
    // N-0706-NEW6/NEW7: サーバーから返ってきた部屋BGM・ボイス可否も反映する。
    if (info.rules?.bgm) setArenaBgm(sanitizeArenaBgm(info.rules.bgm));
    if (typeof info.rules?.voiceEnabled === "boolean") setArenaVoiceEnabled(info.rules.voiceEnabled);
    if (typeof info.voiceEnabled === "boolean") setArenaVoiceEnabled(info.voiceEnabled);
  };

  // N-ARENA: 参加前に部屋を確認する (ホスト・人数・ルール・観戦者数を表示)。
  const handleArenaInfoCheck = async () => {
    const code = arenaJoinCode.trim().toUpperCase();
    if (!code) { setError("コードを入力してください。"); return; }
    setError(null);
    setArenaInfoBusy(true);
    const info = await getArenaInfo(code);
    setArenaInfoBusy(false);
    if (!info.ok || !info.exists) {
      setArenaInfo(null);
      setError(info.error === "timeout" ? "サーバーからの応答がありませんでした。接続を確認してください。" : "部屋が見つかりませんでした。コードを確認してください。");
      return;
    }
    setArenaInfo(info);
    if (info.waitingQueue) setArenaQueue(info.waitingQueue);
    if (info.arenaLog) setArenaLog(info.arenaLog);
    if (typeof info.arenaBattles === "number") setArenaBattles(info.arenaBattles);
    if (info.arenaStreaks) setArenaStreaks(info.arenaStreaks);
    if (info.rotation) setArenaRotation(info.rotation);
    if (info.arenaType) setArenaType(info.arenaType);
    // N-0706-NEW6/NEW7: 部屋BGM・ボイス可否も表示用に反映する。
    if (info.rules?.bgm) setArenaBgm(sanitizeArenaBgm(info.rules.bgm));
    if (typeof info.rules?.voiceEnabled === "boolean") setArenaVoiceEnabled(info.rules.voiceEnabled);
  };

  // N-ARENA: コードで専用部屋に対戦者として参加する。
  // O-NEW85: 公開アリーナ一覧を取得する (フィルタ付き)。サーバーは 10回/分まで。
  const refreshArenaList = async () => {
    if (!connected || arenaListBusy) return;
    setArenaListBusy(true);
    setArenaListError(null);
    const res = await listArenas({
      arenaType: arenaListType === "" ? null : arenaListType,
      maxPlayers: arenaListMaxPlayers === "" ? null : arenaListMaxPlayers,
      teamMode: arenaListTeam === "" ? null : arenaListTeam === "on",
    });
    setArenaListBusy(false);
    if (!res.ok) {
      setArenaListError(res.error === "rate-limited" ? "取得が多すぎます。しばらく待ってください。" : "一覧を取得できませんでした。");
      return;
    }
    setArenaListPublic(res.public ?? []);
    setArenaListFriends(res.friends ?? []);
  };

  // O-NEW85: 公開アリーナ一覧の1行 (公開・フレンド共通)。
  // O-NEW88: パスワード付きの部屋は行の入力欄でパスワードを入れてそのまま
  // 参加・観戦できる (行のパスワードを優先し、参加フォームとは別管理)。
  const renderArenaListRow = (e: FighterArenaListEntry, fromFriends: boolean) => (
    <div key={e.matchId} className="mt-2 rounded-xl bg-white/5 p-3 text-left">
      <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-white">
        <span>{e.hostName ?? "—"}</span>
        <span className="text-xs font-normal text-white/70">{ARENA_TYPE_LABELS[e.arenaType] ?? e.arenaType}</span>
        {fromFriends && (<span className="rounded-full bg-white/10 px-2 py-0.5 text-xs">フレンド</span>)}
        {e.hasPassword && (<span className="rounded-full bg-white/10 px-2 py-0.5 text-xs">パスワードあり</span>)}
      </div>
      <div className="mt-0.5 text-xs text-white/70">
        {e.playerCount}/{e.maxPlayers}人・観戦 {e.spectatorCount}/{e.maxSpectators}人・{e.timeBattle ? "タイム戦" : `${e.stocks}ストック`}・{e.timeLimit === 0 ? "時間なし" : `${e.timeLimit / 60}分`}{e.teamMode ? "・チーム戦" : ""}{e.status ? `・${e.status}` : ""}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {e.hasPassword && (
          <input
            value={arenaListPasswords[e.matchId] ?? ""}
            onChange={(ev) => setArenaListPasswords((prev) => ({ ...prev, [e.matchId]: ev.target.value.replace(/[^0-9]/g, "").slice(0, 8) }))}
            placeholder="パスワード"
            inputMode="numeric"
            aria-label={`${e.hostName ?? "部屋"}のパスワード`}
            className="w-36 rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white placeholder:text-white/70"
          />
        )}
        <button
          type="button"
          onClick={() => { playOnlineSfx("confirm"); void handleJoinArena(e.matchId, arenaListPasswords[e.matchId]); }}
          disabled={busy || !connected}
          className="rounded-xl bg-white px-4 py-2 text-sm font-bold text-slate-900 disabled:opacity-50"
        >
          参加する
        </button>
        <button
          type="button"
          onClick={() => { playOnlineSfx("confirm"); void handleSpectate(e.matchId, arenaListPasswords[e.matchId]); }}
          disabled={busy || !connected}
          className="rounded-xl bg-amber-400 px-4 py-2 text-sm font-bold text-slate-900 disabled:opacity-50"
        >
          観戦する
        </button>
      </div>
    </div>
  );

  const handleJoinArena = async (codeOverride?: string, passwordOverride?: string) => {
    const code = (codeOverride ?? arenaJoinCode).trim().toUpperCase();
    if (!code) { setError("コードを入力してください。"); return; }
    if (!connected) { setError("接続が必要です。ログアウト→ログインし直すと直ることがあります。"); return; }
    setError(null);
    setBusy(true);
    // O-NEW88: 行のパスワードを優先する (未入力なら参加フォームのパスワード)。
    const res = await joinArenaByCode(code, (passwordOverride ?? arenaJoinPassword) || undefined, { charId, color: myColor });
    setBusy(false);
    applyPenaltyAck(res);
    if (res.ok && res.matchId) {
      if (res.rules) {
        setArenaRules(res.rules);
        // N-0706-NEW6/NEW7: 参加した部屋の BGM・ボイス可否を反映する。
        if (res.rules.bgm) setArenaBgm(sanitizeArenaBgm(res.rules.bgm));
        if (typeof res.rules.voiceEnabled === "boolean") setArenaVoiceEnabled(res.rules.voiceEnabled);
      }
      setIsArenaHost(false);
      applyJoinResult(res);
      // N-2306-NEW1/3: 待機列・ログも更新する (参加時は arena-update が来ないため)。
      void refreshArenaMeta(code);
    } else if (res.error === "kicked") {
      // O-NEW89: キックされたアリーナには再入場できない (B班のサーバー側が弾く)。
      setError("キックされたためこのアリーナには再入場できません。");
    }
  };

  // N-ARENA: 試合を観戦する。成功したら観戦専用ルームに入り、以降
  // fighter:spec-state (約12.5Hz) で試合を描く。観戦中は入力を送らない。
  const handleSpectate = async (codeOverride?: string, passwordOverride?: string) => {
    const code = (codeOverride ?? arenaJoinCode).trim().toUpperCase();
    if (!code) { setError("コードを入力してください。"); return; }
    if (!connected) { setError("接続が必要です。ログアウト→ログインし直すと直ることがあります。"); return; }
    setError(null);
    setBusy(true);
    // O-NEW88: 行のパスワードを優先する (未入力なら参加フォームのパスワード)。
    const res = await spectateMatch(code, (passwordOverride ?? arenaJoinPassword) || undefined);
    setBusy(false);
    if (!res.ok) {
      setError(
        res.error === "timeout" ? "サーバーからの応答がありませんでした。接続を確認してください。"
        : res.error === "spectators-full" ? "観戦者は満員です。"
        : res.error === "wrong-password" ? "パスワードが違います。"
        : res.error === "kicked" ? "キックされたためこのアリーナには再入場できません。"
        : "観戦できませんでした。コードを確認してください。",
      );
      return;
    }
    if (res.rules) {
      setArenaRules(res.rules);
      // N-0706-NEW6/NEW7: 観戦する部屋の BGM・ボイス可否を反映する
      // (観戦者にはボイスUIを出さないが、表示用の値は保持する)。
      if (res.rules.bgm) setArenaBgm(sanitizeArenaBgm(res.rules.bgm));
      if (typeof res.rules.voiceEnabled === "boolean") setArenaVoiceEnabled(res.rules.voiceEnabled);
    }
    setSpecCount(res.spectatorCount ?? getSpectatorCount());
    setIsArenaHost(false);
    // N-2306-NEW7: 試合中の入室は次試合まで待たされる (spec-state はまだ届かない)。
    setSpecPending(res.pendingSpectate === true);
    setSpectating(true);
    setMatchCode(res.matchId ?? code);
    // N-2306-NEW1/3: 待機列・ログも更新する。
    void refreshArenaMeta(code);
    setMySlot(null);
    setOpponentName("");
    setEndInfo(null);
    setHud(null);
    setLobbyPlayers(null);
    stateRef.current = null;
    prevSnapRef.current = null;
    currSnapRef.current = null;
    setPhase("fight");
  };

  // N-ARENA: 観戦をやめてロビーへ戻る。
  const handleLeaveSpectate = () => {
    resetToLobby();
  };

  // N-ARENA: 参加者をキックする (ホストのみ)。
  const handleArenaKick = async (targetUserId: string) => {
    const res = await kickFromArena(targetUserId);
    if (!res.ok) setError("キックできませんでした。");
  };

  // O-NEW90: 通報を送る (fighter:report-player。B班のサーバー側ハンドラが受ける)。
  const handleSubmitReport = async () => {
    if (!reportTarget || reportBusy) return;
    setReportBusy(true);
    setReportError(null);
    const res = await reportPlayer(reportTarget.userId, reportReason, reportDetails.trim() || undefined, getMatchId() ?? undefined);
    setReportBusy(false);
    if (res.ok) {
      setReportTarget(null);
      setReportDetails("");
      showOnlineToast("通報を送信しました。");
      return;
    }
    if (res.error === "already-reported") {
      setReportTarget(null);
      setReportDetails("");
      showOnlineToast("すでに通報済みです。");
      return;
    }
    setReportError(
      res.error === "rate-limited" ? "通報が多すぎます。しばらく待ってください。"
      : res.error === "invalid-target" ? "通報できませんでした。相手を確認してください。"
      : res.error === "unauthorized" ? "ログインが必要です。ログインし直してください。"
      : "通報を送信できませんでした。",
    );
  };

  // N-ARENA: アリーナの試合を開始する (ホストのみ。2人以上で開始)。
  const handleArenaStart = async () => {
    setError(null);
    const res = await startArenaMatch();
    if (!res.ok) setError(res.error === "not-enough-players" ? "開始には2人以上の参加者が必要です。" : "試合を開始できませんでした。");
  };

  // N-2306-NEW2: アリーナのルールを変更する (ホストのみ。作成後でも可)。
  const handleArenaRulesChange = async () => {
    setError(null);
    setBusy(true);
    const res = await updateArenaRules({
      stocks: arenaStocks, timeLimit: arenaTimeLimit, stageMode: arenaStageMode,
      // S-2911-NEW154: タイム戦 (ルール変更で fighter:arena-rules へ送る)。
      timeBattle: arenaTimeBattle,
      firstTo: arenaFirstTo, handicaps: arenaHandicaps, underdogBoost: arenaUnderdogBoost,
      maxSpectators: arenaMaxSpectators, rotation: arenaRotation, arenaType,
      // N-0706-NEW6/NEW7: 部屋BGM・ボイス可否もルール変更で送る。
      bgm: arenaBgm, voiceEnabled: arenaVoiceEnabled,
    });
    setBusy(false);
    applyPenaltyAck(res);
    if (!res.ok) {
      setError(
        res.error === "not-elite" ? "エリート限定にするには、エリートスマッシュのファイターが必要です。"
        : res.error === "is-elite" ? "初心者限定にするには、エリートスマッシュのファイターが無いことが必要です。"
        : res.error === "cannot-change-players" ? "最大人数は変更できません。"
        : "ルールを変更できませんでした。",
      );
      return;
    }
    if (res.rules) setArenaRules(res.rules);
    showOnlineToast("ルールを変更しました");
  };

  // N-2306-NEW3: アリーナの定型文メッセージを送る。
  const handleSendArenaMessage = async (presetId: string) => {
    const res = await sendArenaMessage(presetId);
    if (!res.ok) setError("メッセージを送れませんでした。");
  };

  // N-0706-NEW7: アリーナのボイスチャットに参加する (参加者向け。
  // voiceEnabled の部屋だけ。マイク許可が要る)。
  const handleJoinArenaVoice = async () => {
    if (arenaVoiceBusy || !matchCode) return;
    setArenaVoiceBusy(true);
    setArenaVoiceError(null);
    const res = await joinArenaVoice(matchCode);
    setArenaVoiceBusy(false);
    if (!res.ok) {
      setArenaVoiceError(
        res.error === "mic-denied" ? "マイクが許可されませんでした。ブラウザのマイク許可を確認してください。"
        : res.error === "mic-unavailable" ? "この端末・ブラウザではマイクが使えません。"
        : "ボイスチャットに参加できませんでした。",
      );
      return;
    }
    setArenaVoiceJoined(true);
    setArenaVoiceMutedState(false);
  };

  // N-0706-NEW7: 自分のマイクの ON/OFF を切り替える (ミュート状態を配信する)。
  const handleToggleArenaVoiceMic = () => {
    if (!arenaVoiceJoined) return;
    const next = !arenaVoiceMuted;
    setArenaVoiceMuted(next);
    setArenaVoiceMutedState(next);
  };

  // N-0706-NEW7: アリーナのボイスチャットから抜ける (ロビーへ戻るとき用。
  // leaveMatch / leaveSpectate からも fighterNet 側で leave が送られる)。
  const leaveArenaVoiceUi = () => {
    leaveArenaVoice();
    setArenaVoiceJoined(false);
    setArenaVoicePeers([]);
    setArenaVoiceStreams([]);
    setArenaVoiceMutedState(false);
    setArenaVoiceError(null);
  };

  // N-0706-NEW8: ランダム観戦。サーバーから共有リプレイを1件もらい、
  // 入力リプレイとして再生する。1件も無ければその旨を表示する。
  const handleSpecRandom = async () => {
    if (specRandomBusy || !connected) return;
    setSpecRandomBusy(true);
    setSpecNoReplay(false);
    setError(null);
    const res = await requestRandomSpecReplay();
    setSpecRandomBusy(false);
    if (!res.ok || !res.data || !res.replayId) {
      if (res.error === "no-replay" || res.error === "no-replays") setSpecNoReplay(true);
      else setError(res.error === "timeout" ? "サーバーからの応答がありませんでした。接続を確認してください。" : "ランダム観戦のリプレイを取得できませんでした。");
      return;
    }
    const raw = res.data as { players?: { name: string; charId: CharacterId }[] };
    // N-2606-NEW1: 2人に切り捨てない。全員分を specPlayers に入れる。
    // 2位予想UIは 4人以上で表示される（本家通り）。players は
    // fighterValidateReplayData により 2〜8人・各 name／charId 付きと検証済み。
    const players = res.players ?? raw.players ?? [];
    setSpecPlayers(players);
    setSpecPredicted(null);
    setSpecPredictedSecond(null);
    setSpecResult(null);
    specFinishSentRef.current = false;
    setSpecReplayId(res.replayId);
    startInputReplay(res.data, "ランダム観戦");
  };

  // N-0706-NEW8: ランダム観戦の勝者予想を送る (再生前・再生中)。
  // winner は対戦者のスロット番号 (1 始まり)。N-2506-NEW-C: 2位予想も
  // 一緒に送る (サーバーは最新のペアで上書き保存するため、片方だけ選んだ
  // 状態でも、選んだ側だけを送る)。選び直しも可能 (送り直す)。
  const handleSpecPredict = async (winner: number) => {
    if (!specReplayId || specPredicted === winner) return;
    setSpecPredicted(winner);
    const res = await sendSpecPredict(specReplayId, winner, specPredictedSecondRef.current);
    if (!res.ok) {
      setSpecPredicted(null);
      setError("予想を送れませんでした。もう一度お試しください。");
    }
  };

  // N-2506-NEW-C (0706): ランダム観戦の2位予想を送る (再生前・再生中)。
  // 勝者予想が無くても2位だけ送れる。勝者予想と別々に選べる。
  const handleSpecPredictSecond = async (second: number) => {
    if (!specReplayId || specPredictedSecond === second) return;
    setSpecPredictedSecond(second);
    const res = await sendSpecPredict(specReplayId, specPredictedRef.current, second);
    if (!res.ok) {
      setSpecPredictedSecond(null);
      setError("予想を送れませんでした。もう一度お試しください。");
    }
  };

  // N-0706-NEW8: ランダム観戦のリプレイ終了時に1回だけ送り、ポイント
  // 結果 (プレディクションポイント) を表示する。予想なしは winner 0。
  // N-2506-NEW-C: 勝者・2位とも predict 時と同じ値を送る (違う値を送ると
  // 照合が合わず不正解になる)。応答の secondStatus／secondGained も表示する。
  const finishSpecReplayOnce = async () => {
    const replayId = specReplayIdRef.current;
    if (!replayId || specFinishSentRef.current) return;
    specFinishSentRef.current = true;
    const res = await finishSpecReplay(replayId, specPredictedRef.current, specPredictedSecondRef.current);
    if (res.ok) {
      setSpecResult({ points: res.points, streak: res.streak, correct: res.correct, winnerCorrect: res.winnerCorrect, secondCorrect: res.secondCorrect, secondGained: res.secondGained, secondStatus: res.secondStatus });
    }
  };

  // N-2306-NEW4: 観戦から対戦に参加する (待機列経由)。
  const handleJoinRingFromSpectate = async () => {
    if (!connected) { setError("接続が必要です。ログアウト→ログインし直すと直ることがあります。"); return; }
    setError(null);
    setBusy(true);
    const res = await joinArenaQueue(charId);
    setBusy(false);
    applyPenaltyAck(res);
    if (!res.ok) {
      setError(
        res.error === "not-elite" ? "エリート限定の部屋です。エリートスマッシュのファイターが必要です。"
        : res.error === "is-elite" ? "初心者限定の部屋です。エリートスマッシュのファイターがある方は入れません。"
        : res.error === "queue-full" ? "待機列が満員です。"
        : res.error === "kicked" ? "キックされたためこのアリーナには再入場できません。"
        : "参加できませんでした。",
      );
      return;
    }
    if (res.action === "join-ring") {
      // 待機中で空きスロットがあるため、リングに直接入る。
      setMyQueuePosition(null);
      await handleJoinArena();
      return;
    }
    if (res.action === "already-queued") {
      setMyQueuePosition(typeof res.position === "number" ? res.position : null);
      showOnlineToast(`すでに待機列に入っています (${res.position ?? "?"}番目)`);
      return;
    }
    setMyQueuePosition(typeof res.position === "number" ? res.position : null);
    showOnlineToast(`待機列の${res.position ?? "?"}番目に入りました`);
  };

  // N-2306-NEW4: 待機列から抜ける。
  const handleLeaveArenaQueue = async () => {
    const res = await leaveArenaQueue();
    if (res.ok) {
      setMyQueuePosition(null);
      showOnlineToast("待機列から抜けました");
    } else {
      setError("待機列から抜けられませんでした。");
    }
  };

  // P0-3: 本物のリマッチ (同じ部屋・同じキャラで即再戦。本家はキャラ変更不可)。
  // サーバーが未対応の場合は 8 秒でタイムアウトし、エラーだけ出して結果画面に残る
  // (従来の「ロビーに戻る → 新規作成」も引き続き使える)。
  // P1-3: 敗者なら指名したステージ (カウンターピック) を載せて送る。
  // 勝者が送った stageId はサーバーが無視する。
  const handleRematch = async () => {
    // N-ARENA: 観戦者はリマッチを申し込まない (観戦は自動で継続する)。
    if (spectatingRef.current) return;
    if (rematchState !== "idle") return;
    if (!connected) { setError("接続が必要です。ログアウト→ログインし直すと直ることがあります。"); return; }
    // O-ELITE-UI: エリートの出入りでリマッチ不可の試合は送らない (本家 v4.0.0 通り)。
    if (endInfo?.rematchAllowed === false) { setError("エリートの出入りがあったため、この試合ではリマッチできません。ロビーに戻ってください。"); return; }
    // R-P1-6: 受付期限切れの試合は送らない。
    if (rematchExpired) { setError("リマッチの受付は終了しました。ロビーに戻ってください。"); return; }
    setError(null);
    const amLoser = endInfo && mySlot ? endInfo.winner !== 0 && endInfo.winner !== mySlot : false;
    const opts: FighterRematchOptions = { color: myColor };
    // O-QCHAR: クイックプレイのリマッチは敗者のステージ指名なし (本家通り)。
    if (amLoser && counterPickStageRef.current && !endInfo?.quickplay) opts.stageId = counterPickStageRef.current;
    pendingRematchOptsRef.current = opts;
    setChangeCharOpen(false);
    setRematchState("waiting");
    const res = await requestRematch(opts);
    // R-P1-6: 申し込みが通れば部屋の保持期限が 180 秒延びる (サーバーが
    // lastActive を更新するため)。待機の期限表示もそれに合わせる。
    if (res.ok) {
      rematchDeadlineRef.current = Date.now() + 180 * 1000;
      setRematchExpired(false);
      setRematchRemainSec(180);
    }
    if (!res.ok) {
      pendingRematchOptsRef.current = null;
      setRematchState("idle");
      setError(res.error === "timeout" ? "リマッチの応答がありませんでした。接続を確認してください。" : res.error === "elite-no-rematch" ? "エリートの出入りがあったため、この試合ではリマッチできません。ロビーに戻ってください。" : "リマッチの送信に失敗しました。");
    }
  };

  // P1-3: キャラを変えて再戦する (本家の「キャラクターを変更して再戦」)。
  // 同じ部屋のまま、両者がキャラを選び直してから再戦する。相手が断れば
  // ロビーに戻らず結果画面に残る (通常のリマッチも引き続き申し込める)。
  // O-QCHAR: クイックプレイのリマッチでキャラ変更はできない (本家通り)。
  const handleChangeCharRematch = async () => {
    if (rematchState !== "idle") return;
    if (endInfo?.quickplay) { setError("クイックプレイのリマッチではキャラを変更できません。ロビーに戻ってください。"); return; }
    if (endInfo?.rematchAllowed === false) { setError("エリートの出入りがあったため、この試合ではリマッチできません。ロビーに戻ってください。"); return; }
    // R-P1-6: 受付期限切れの試合は送らない。
    if (rematchExpired) { setError("リマッチの受付は終了しました。ロビーに戻ってください。"); return; }
    if (!connected) { setError("接続が必要です。ログアウト→ログインし直すと直ることがあります。"); return; }
    setError(null);
    const amLoser = endInfo && mySlot ? endInfo.winner !== 0 && endInfo.winner !== mySlot : false;
    const opts: FighterRematchOptions = { changeChar: true, charId: changeCharIdRef.current, color: myColor };
    if (amLoser && counterPickStageRef.current) opts.stageId = counterPickStageRef.current;
    pendingRematchOptsRef.current = opts;
    setChangeCharOpen(false);
    setWaitingChangeChar(changeCharIdRef.current);
    setRematchState("waiting");
    const res = await requestRematch(opts);
    // R-P1-6: 申し込みが通れば部屋の保持期限が 180 秒延びる (サーバーが
    // lastActive を更新するため)。待機の期限表示もそれに合わせる。
    if (res.ok) {
      rematchDeadlineRef.current = Date.now() + 180 * 1000;
      setRematchExpired(false);
      setRematchRemainSec(180);
    }
    if (!res.ok) {
      pendingRematchOptsRef.current = null;
      setWaitingChangeChar(null);
      setRematchState("idle");
      setError(res.error === "timeout" ? "リマッチの応答がありませんでした。接続を確認してください。" : res.error === "elite-no-rematch" ? "エリートの出入りがあったため、この試合ではリマッチできません。ロビーに戻ってください。" : "リマッチの送信に失敗しました。");
    }
  };

  const handleRematchRespond = async (accept: boolean) => {
    // P1-3: 承諾時に自分の条件を載せる。敗者なら指名ステージ、キャラ変え
    // 申し込みなら自分の新しいキャラ (変えない場合は今のキャラ)。
    // O-QCHAR: クイックプレイでは敗者のステージ指名・キャラ変更を送らない。
    const amLoser = endInfo && mySlot ? endInfo.winner !== 0 && endInfo.winner !== mySlot : false;
    const opts: FighterRematchOptions = { color: myColor };
    if (accept && !endInfo?.quickplay) {
      if (amLoser && counterPickStageRef.current) opts.stageId = counterPickStageRef.current;
      if (rematchChangeCharRef.current) opts.charId = changeCharIdRef.current;
    }
    setRematchState("idle");
    setRematchFrom("");
    resetPickFlowResult();
    const res = await respondRematch(accept, opts);
    if (!res.ok && accept) setError(res.error === "elite-no-rematch" ? "エリートの出入りがあったため、この試合ではリマッチできません。ロビーに戻ってください。" : "リマッチの送信に失敗しました。");
  };

  // リザルト送り (Enter のみ): 本家同様、結果画面をキーで進める。
  // 196L: 以前は J / Space も受け付けていたが、ソロ/CPU 戦では J = 攻撃・Space = ジャンプのため
  // 負けた直後の連打でリザルトを素通りして即再戦してしまっていた。Enter (NumpadEnter) のみに分離。
  // 段階 0/1 (GAME! / 勝利ポーズ) では次へ、段階 2 では既定の行動へ
  // V-T3d: 段階 1 では十字キー上・右・左で勝利ポーズを選べる。
  // (リマッチ申し込み中は承諾、返答待ち中は何もしない、未申し込みならリマッチを申し込む)。
  // P1-3: キャラ変えの選択中は J を無効にする (選択中の誤って即リマッチしないため)。
  useEffect(() => {
    if (phase !== "result") return;
    const advance = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (resultStage === 1 && (e.code === "ArrowUp" || e.code === "ArrowRight" || e.code === "ArrowLeft")) {
        setVictoryPoseIdx(e.code === "ArrowUp" ? 0 : e.code === "ArrowRight" ? 1 : 2);
        return;
      }
      if (e.code !== "Enter" && e.code !== "NumpadEnter") return;
      if (changeCharOpenRef.current) return;
      e.preventDefault();
      const ae = document.activeElement as HTMLElement | null;
      if (ae && ae.tagName === "BUTTON") ae.blur();
      keysRef.current.clear();
      edgeRef.current.clear();
      if (resultStage < 2) { setResultStage(resultStage + 1); return; }
      if (rematchState === "prompt") handleRematchRespond(true);
      else if (rematchState === "idle") handleRematch();
    };
    window.addEventListener("keydown", advance);
    return () => window.removeEventListener("keydown", advance);
  }, [phase, resultStage, rematchState]);

  // V-2911-NEW209: 結果画面の段階 1 (勝利ポーズ選択) ではゲームパッドの
  // 十字キーでもポーズを選べる (本家: 十字キー上→ポーズ1・右→ポーズ2・
  // 左→ポーズ3。下はランダムのため何もしない)。キーボード矢印キーの
  // 既存動作はそのまま。押しっぱなしで繰り返し発火しないよう立ち上がり
  // (エッジ) だけを拾う。firstPad() はこのブラウザに繋がった自分の
  // パッドだけを返すため、相手のパッドを拾うことはない (対戦中ループの
  // readPadInput と同じ分離パターン)。
  const victoryPosePadPrevRef = useRef({ up: false, right: false, left: false });
  useEffect(() => {
    if (phase !== "result" || resultStage !== 1) return;
    const readDpad = () => {
      const pad = firstPad();
      if (!pad) return { up: false, right: false, left: false };
      return {
        up: pad.buttons[12]?.pressed ?? false,
        right: pad.buttons[15]?.pressed ?? false,
        left: pad.buttons[14]?.pressed ?? false,
      };
    };
    // 開始時点で既に押されている方向は「押した瞬間」とみなさない
    // (試合中に十字キーを押しっぱなしだった場合の誤発火を防ぐ)。
    victoryPosePadPrevRef.current = readDpad();
    const timer = setInterval(() => {
      const cur = readDpad();
      const prev = victoryPosePadPrevRef.current;
      victoryPosePadPrevRef.current = cur;
      if (cur.up && !prev.up) setVictoryPoseIdx(0);
      else if (cur.right && !prev.right) setVictoryPoseIdx(1);
      else if (cur.left && !prev.left) setVictoryPoseIdx(2);
      // D-pad 下 (ボタン 13) は本家通りランダム扱い = 何もしない。
    }, 80);
    return () => clearInterval(timer);
  }, [phase, resultStage]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(matchUrl);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = matchUrl;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // DM 招待: ユーザー名で検索 → 選んで送信。
  useEffect(() => {
    if (!inviteQuery.trim() || phase !== "waiting") { setInviteResults([]); return; }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/users/search?q=${encodeURIComponent(inviteQuery.trim())}`);
        if (!res.ok) return;
        const users = (await res.json()) as SearchedUser[];
        setInviteResults(Array.isArray(users) ? users.slice(0, 8) : []);
      } catch { /* 検索失敗は無視 */ }
    }, 300);
    return () => clearTimeout(timer);
  }, [inviteQuery, phase]);

  const handleInviteDm = async (user: SearchedUser) => {
    setInviteBusy(true);
    setInviteSent(null);
    try {
      const res = await fetch(`/api/dm/${user.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: `スマッシュ対戦に招待します！\n${matchUrl}` }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(data?.error || "DM の送信に失敗しました。");
      } else {
        setInviteSent(`${user.displayName || user.username} さんに招待を送りました`);
        setInviteResults([]);
        setInviteQuery("");
      }
    } catch {
      setError("DM の送信に失敗しました。");
    } finally {
      setInviteBusy(false);
    }
  };

  const touchHold = (key: "left" | "right" | "shield" | "up" | "down" | "attack" | "jump", on: boolean) => {
    touchRef.current[key] = on;
  };
  const touchTap = (key: "special" | "grab" | "taunt") => {
    touchRef.current[key] = true;
  };
  /** ホールド系ボタン (押し続けている間 true) のポインター操作。 */
  const holdProps = (key: "left" | "right" | "shield" | "up" | "down" | "attack" | "jump") => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.preventDefault();
      touchHold(key, true);
    },
    onPointerUp: () => touchHold(key, false),
    onPointerLeave: () => touchHold(key, false),
    onPointerCancel: () => touchHold(key, false),
  });

  const iWon = endInfo && mySlot ? endInfo.winner === mySlot : false;
  // R-P1-7: 引き分け (両切断など。サーバーが draw を送る。winner === 0 でも同じ)。
  const isDraw = endInfo ? endInfo.draw === true || endInfo.winner === 0 : false;
  // R-1906-NEW7: セット戦の勝敗 (サーバーが endInfo に載せる setWins/setWinner/firstTo)。
  const setWinsOnline = endInfo?.setWins ?? [];
  const setTotalOnline = setWinsOnline.reduce((a, b) => a + b, 0);
  const setFirstToOnline = endInfo?.firstTo ?? 0;
  const setDecidedOnline = setFirstToOnline > 0 && setWinsOnline.some((w) => w >= setFirstToOnline);
  const setActiveOnline = setFirstToOnline > 0 && setTotalOnline > 0 && !setDecidedOnline;
  // N-FFA-UI: 結果の順位 (残ストック → KOs → 与ダメージ。本家と同じ順)。
  // resultWinner はサーバーが決めた勝者、resultOthers はそれ以外の順位順。
  const resultRanked = hud ? [...hud.players].map((pp, i) => ({ p: pp, slot: i + 1 })).sort((a, b) => fighterResultRank(a.p, b.p)) : [];
  const resultWinner = endInfo && endInfo.winner > 0 ? hud?.players[endInfo.winner - 1] ?? null : null;
  const resultOthers = resultRanked.filter(({ slot }) => slot !== endInfo?.winner);
  // ONL-NEW-11: ノーコンテスト (両者切断。引き分けとは区別して表示する)。
  const isNoContest = endInfo ? endInfo.reason === "disconnect-both" || endInfo.reason === "desync" : false;
  // V-2911-NEW196: ジョーカーの切りふだ直行 (hud 経由。B班のサーバー対応後に載る。無ければ通常表示)。
  const isJokerFsDirect = hud?.jokerFsDirect === true || endInfo?.jokerFsDirect === true;
  // O-HP: HUD のダメージ表示。体力制では残り HP (HP 123)、% 制では蓄積% (123.4%)。
  // 体力制の色は受けたダメージ (staminaHp - hp) で決める (% 制と同じ見た目)。
  // N-FFA-UI: 3〜4人乱闘でも使えるようスロット番号で引く (players[slot-1])。
  const hudDamage = (slot: number) => {
    const p = hud?.players[slot - 1];
    const stamina = (hud?.staminaHp ?? 0) > 0;
    const taken = stamina ? (hud?.staminaHp ?? 0) - (p?.hp ?? 0) : (p?.damage ?? 0);
    return { stamina, value: stamina ? Math.max(0, Math.round(p?.hp ?? 0)) : (p?.damage ?? 0), color: damageColor(Math.max(0, taken)), everDamaged: p?.everDamaged ?? false };
  };
  const dmg1 = hudDamage(1);
  const dmg2 = hudDamage(2);
  const dmg3 = hudDamage(3);
  const dmg4 = hudDamage(4);
  // P0-B: 自分の RTT と品質表示 (HUD 用。netstats が届くまで表示しない)。
  const myRtt = net && mySlot ? net.rtt[mySlot - 1] ?? 0 : 0;
  const netQ = net ? netQuality(myRtt) : null;
  const endReasonText =
    endInfo?.reason === "opponent-left" ? "相手が退出しました。"
    : endInfo?.reason === "disconnect" ? "相手の接続が切れました（復帰がありませんでした）。"
    : endInfo?.reason === "disconnect-both" ? "両者の接続が切れたため、ノーコンテストになりました。"
    : endInfo?.reason === "desync" ? "通信のずれを検出したため、ノーコンテストになりました。"
    : endInfo?.reason === "timeout" ? "時間切れによる勝敗です。"
    : "";

  // V-2911-NEW204: 切りふだ発動中 (全切りふだ) はポーズ中のカメラ操作だけ不可
  // (ポーズ自体は総攻撃/スーパーノヴァ以外では可能)。ポーズ中はサーバーが
  // シミュレーションを止めるため発動状態はポーズ時点のまま。
  const pauseCamBlocked = isFinalSmashActive(stateRef.current);

  return (
    <div ref={wrapRef} className="game-shell fg-wrap">
      {/* フルスクリーン中の着信・DM・通知バナー用ホスト（通常時は描画しない） */}
      <TopBannerCenter placement="fullscreen" />
      {/* 2026-11-24 calls-persist A: フルスクリーン中の通話ミニバー（ボイス／DM通話の操作用。通話中のみ描画） */}
      <FullscreenCallBar />
      <style>{`
@keyframes fg-dmg-pop { 0% { transform: scale(1.6); } 55% { transform: scale(0.92); } 100% { transform: scale(1); } }
@keyframes fg-game-in { 0% { transform: scale(0.35) rotate(-6deg); opacity: 0; } 55% { transform: scale(1.18) rotate(2deg); opacity: 1; } 100% { transform: scale(1) rotate(0deg); opacity: 1; } }
@keyframes fg-fade-up { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
@keyframes fg-cd-pop { 0% { transform: scale(1.7); opacity: 0.5; } 30% { transform: scale(1); opacity: 1; } 100% { transform: scale(0.94); opacity: 1; } }
@keyframes fg-select-sparkle { 0%, 100% { opacity: 0.2; transform: scale(0.7) rotate(0deg); } 50% { opacity: 1; transform: scale(1.15) rotate(20deg); } }
.fg-select-sparkle { display: inline-block; animation: fg-select-sparkle 1.2s ease-in-out infinite; text-shadow: 0 0 6px rgba(255,230,120,0.9); }
/* V-2706-NEW38: HUD の％数字の黒縁 (本家: ダメージメーターの数字には太い黒いアウトラインがある。SmashWiki DamageMeterSSBU.png で目視確認。画面外インジケーターの％は canvas の strokeText で既に黒縁付きのため、HUD 側をこちらに合わせる。NEW7 も同時に解消)。 */
.fg-dmg-outline { text-shadow: 2px 0 0 rgba(0,0,0,0.85), -2px 0 0 rgba(0,0,0,0.85), 0 2px 0 rgba(0,0,0,0.85), 0 -2px 0 rgba(0,0,0,0.85), 2px 2px 0 rgba(0,0,0,0.85), -2px -2px 0 rgba(0,0,0,0.85), 2px -2px 0 rgba(0,0,0,0.85), -2px 2px 0 rgba(0,0,0,0.85); }
@keyframes fg-start-glow { 0%, 100% { box-shadow: 0 0 22px rgba(255,214,10,0.35); } 50% { box-shadow: 0 0 36px rgba(255,214,10,0.65); } }
@keyframes fg-confetti-fall { 0% { opacity: 1; transform: translateY(-4vh) rotate(0deg); } 100% { opacity: 0.9; transform: translateY(105vh) rotate(720deg); } }
.fg-dmg-pop { display: inline-block; animation: fg-dmg-pop 0.35s ease-out; }
.fg-game-in { animation: fg-game-in 0.55s cubic-bezier(0.2, 1.4, 0.4, 1) both; }
.fg-fade-up { animation: fg-fade-up 0.4s ease-out both; }
.fg-cd-pop { display: inline-block; animation: fg-cd-pop 0.9s ease-out both; }
.fg-start-glow { animation: fg-start-glow 1.8s ease-in-out infinite; }
.fg-font { font-family: "Arial Black", "Hiragino Kaku Gothic ProN", "Hiragino Sans", "Noto Sans JP", "Yu Gothic", sans-serif; letter-spacing: -0.01em; }
.fg-wrap:fullscreen { background: #0b1020; overflow-y: auto; padding: 12px; }
@keyframes fg-ko-burst { 0% { transform: scale(1); filter: brightness(1); } 25% { transform: scale(1.8); filter: brightness(1.7) drop-shadow(0 0 14px rgba(255,46,99,0.9)); } 100% { transform: scale(1.15); filter: brightness(1.1); } }
@keyframes fg-winner-flame { 0%, 100% { filter: brightness(1.05) drop-shadow(0 0 4px rgba(255,140,0,0.7)); } 50% { filter: brightness(1.5) drop-shadow(0 0 14px rgba(255,110,0,0.95)); } }
.fg-ko-burst { display: inline-block; animation: fg-ko-burst 0.9s ease-out; }
.fg-winner-flame { display: inline-block; animation: fg-winner-flame 0.35s ease-in-out infinite; }
@keyframes fg-stock-pop { 0% { transform: scale(1); opacity: 1; filter: none; } 30% { transform: scale(1.7) translateY(-6px); opacity: 1; filter: brightness(1.8) drop-shadow(0 0 10px rgba(255,214,10,0.9)); } 100% { transform: scale(1); opacity: 0.25; filter: grayscale(1); } }
.fg-stock-pop { display: inline-block; animation: fg-stock-pop 0.6s ease-out forwards; }
@keyframes fg-rage-blink { 0%, 100% { color: #ffffff; text-shadow: none; } 50% { color: #ff2a2a; text-shadow: 0 0 10px rgba(255,42,42,0.9); } }
.fg-rage-blink { animation: fg-rage-blink 0.7s steps(2, end) infinite; }
@keyframes fg-eye-glow { 0%, 100% { filter: drop-shadow(0 0 2px rgba(255,214,10,0.5)); } 50% { filter: drop-shadow(0 0 12px rgba(255,214,10,1)) brightness(1.4); } }
.fg-eye-glow { display: inline-block; animation: fg-eye-glow 0.8s ease-in-out infinite; }
@keyframes fg-stock-count-pop { 0% { transform: scale(0.6); opacity: 0; } 15% { transform: scale(1.12); opacity: 1; } 80% { transform: scale(1); opacity: 1; } 100% { transform: scale(1); opacity: 0; } }
.fg-stock-count-pop { animation: fg-stock-count-pop 1.2s ease-out forwards; }
@keyframes fg-shatter-0 { 0% { transform: translate(0,0) rotate(0deg); opacity: 1; } 100% { transform: translate(-10px,-16px) rotate(-24deg); opacity: 0; } }
@keyframes fg-shatter-1 { 0% { transform: translate(0,0) rotate(0deg); opacity: 1; } 100% { transform: translate(14px,-20px) rotate(32deg); opacity: 0; } }
@keyframes fg-shatter-2 { 0% { transform: translate(0,0) rotate(0deg); opacity: 1; } 100% { transform: translate(-20px,-26px) rotate(-44deg); opacity: 0; } }
@keyframes fg-shatter-3 { 0% { transform: translate(0,0) rotate(0deg); opacity: 1; } 100% { transform: translate(26px,-32px) rotate(56deg); opacity: 0; } }
@keyframes fg-shatter-4 { 0% { transform: translate(0,0) rotate(0deg); opacity: 1; } 100% { transform: translate(-30px,-22px) rotate(-64deg); opacity: 0; } }
@keyframes fg-shatter-5 { 0% { transform: translate(0,0) rotate(0deg); opacity: 1; } 100% { transform: translate(34px,-38px) rotate(72deg); opacity: 0; } }
.fg-shatter-digit { display: inline-block; animation: fg-shatter-0 0.9s ease-in forwards; }
/* V-1706-NEW10: 小数点セパレータの初被弾後の上ずれ (本家 Damage meter)。 */
.fg-decimal-up { display: inline-block; transform: translateY(-0.22em); }
.fg-shatter-1 { animation-name: fg-shatter-1; }
.fg-shatter-2 { animation-name: fg-shatter-2; }
.fg-shatter-3 { animation-name: fg-shatter-3; }
.fg-shatter-4 { animation-name: fg-shatter-4; }
.fg-shatter-5 { animation-name: fg-shatter-5; }
@keyframes fg-flame-flicker { 0%, 100% { transform: scaleY(0.75); opacity: 0.75; } 50% { transform: scaleY(1.15); opacity: 1; } }
.fg-flame-tongue { display: inline-block; width: 18px; height: 34px; background: linear-gradient(to top, #ff6a00, #ffb300 55%, #ffe95e); border-radius: 50% 50% 50% 50% / 70% 70% 30% 30%; animation: fg-flame-flicker 0.28s ease-in-out infinite; transform-origin: bottom center; }
@keyframes fg-meter-smoke { 0% { transform: translateY(0) scale(0.7); opacity: 0.55; } 100% { transform: translateY(-42px) scale(1.5); opacity: 0; } }
.fg-meter-smoke { position: absolute; border-radius: 9999px; background: radial-gradient(circle, rgba(230,230,230,0.75) 0%, rgba(200,200,200,0) 70%); animation: fg-meter-smoke 1.3s ease-out infinite; pointer-events: none; }
@keyframes fg-spin { to { transform: rotate(360deg); } }
.fg-spin { animation: fg-spin 0.9s linear infinite; }
@keyframes fg-meter-shake { 0%, 100% { transform: translateX(0); } 20% { transform: translateX(-3px); } 40% { transform: translateX(3px); } 60% { transform: translateX(-2px); } 80% { transform: translateX(2px); } }
.fg-meter-shake { display: inline-block; animation: fg-meter-shake 0.3s ease-out; }
@keyframes fg-fs-bolt { 0%, 100% { opacity: 0.15; transform: translateY(0) scale(0.9); } 50% { opacity: 1; transform: translateY(-1px) scale(1.1); } }
.fg-fs-crackle { pointer-events: none; animation: fg-fs-bolt 0.18s steps(2, end) infinite; filter: drop-shadow(0 0 3px rgba(96,165,250,0.95)); }
/* V-1706-13: 結果画面の動き (描画でできる範囲。専用アートなしのため既存
   ポートレートに動きを付ける)。敗者は拍手の上下動、勝利ポーズは枠ごとに
   違う動き (0=ゆっくりズームイン、1=左右のスウェイ、2=小刻みなバウンス)。
   キャラ固有の拍手アニメ・勝利アニメ本体は専用アートが必要なため未対応。 */
@keyframes fg-loser-clap { 0%, 100% { transform: translateY(0) rotate(-2deg); } 50% { transform: translateY(-4px) rotate(2deg); } }
.fg-loser-clap { display: inline-block; animation: fg-loser-clap 0.7s ease-in-out infinite; }
/* V-2911-NEW192: 拍手しない敗者 (プリン・ミュウツー・アイスクライマー) は静止に近い小さなうなずきだけ。
   ワリオは挑発ポーズ (左右に揺れる近似。専用アートなし)。 */
@keyframes fg-loser-nod { 0%, 100% { transform: translateY(0) rotate(0deg); } 50% { transform: translateY(1px) rotate(1deg); } }
.fg-loser-nod { display: inline-block; animation: fg-loser-nod 1.4s ease-in-out infinite; }
@keyframes fg-loser-taunt { 0%, 100% { transform: translateY(0) rotate(-4deg); } 50% { transform: translateY(-3px) rotate(5deg); } }
.fg-loser-taunt { display: inline-block; animation: fg-loser-taunt 0.9s ease-in-out infinite; }
@keyframes fg-victory-zoom { from { transform: scale(0.92); } to { transform: scale(1.05); } }
.fg-victory-zoom { display: inline-block; animation: fg-victory-zoom 2.4s ease-in-out infinite alternate; }
@keyframes fg-victory-sway { 0%, 100% { transform: translateX(-4px) rotate(-1deg); } 50% { transform: translateX(4px) rotate(1deg); } }
.fg-victory-sway { display: inline-block; animation: fg-victory-sway 1.8s ease-in-out infinite; }
@keyframes fg-victory-bounce { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-8px); } }
.fg-victory-bounce { display: inline-block; animation: fg-victory-bounce 1.1s ease-in-out infinite; }
/* V-2911-NEW198: チーム戦の勝利ポーズはカメラが動かない (本家: 勝利ポーズを追ってカメラが動かない)。
   ジョーカーだけ通常の動くカメラで、その例外は NEW199 の fg-victory-joker がパンで近似する。 */
.fg-victory-static { display: inline-block; }
/* V-2911-NEW199: ジョーカーは左へ走り続け赤い背景がパンする (本家 Victory pose 頁)。
   専用アートなしのため赤い斜めストライプ背景のパンを重ね、走るような左右の揺れで近似。 */
@keyframes fg-joker-pan { from { background-position: 0 0; } to { background-position: 120px 0; } }
.fg-victory-joker-bg { background-image: repeating-linear-gradient(-55deg, rgba(220,38,38,0.5) 0 26px, rgba(127,29,29,0.5) 26px 52px); animation: fg-joker-pan 1.2s linear infinite; }
@keyframes fg-joker-run { 0%, 100% { transform: translateX(6px) translateY(0); } 25% { transform: translateX(-2px) translateY(-4px); } 50% { transform: translateX(-8px) translateY(0); } 75% { transform: translateX(-2px) translateY(-3px); } }
.fg-victory-joker { display: inline-block; animation: fg-joker-run 0.9s ease-in-out infinite; }
/* V-2911-NEW199: サイモンはジャンプして鞭を振り、カメラが横からの視点に切り替わる (本家)。
   専用アートなしのためジャンプ＋鞭振りの回転＋横への移動で近似 (カメラ自体はない)。 */
@keyframes fg-simon-jump { 0%, 100% { transform: translateX(0) translateY(0) rotate(0deg); } 30% { transform: translateX(10px) translateY(-22px) rotate(-6deg); } 60% { transform: translateX(-6px) translateY(-4px) rotate(8deg); } }
.fg-victory-simon { display: inline-block; animation: fg-simon-jump 1.4s ease-in-out infinite; }
/* V-2911-NEW212: 勝者色への色染め＋斬撃風の画面遷移 (本家はスマブラ4の記述。Ultimate での明文は未確認)。
   色染めは勝者ポート色の半透明オーバーレイ (色は style で指定)、遷移は斜めのスイープ1回。 */
.fg-winner-tint { pointer-events: none; position: absolute; inset: 0; opacity: 0.16; }
@keyframes fg-slash-sweep { 0% { left: -30%; opacity: 0.9; } 60% { opacity: 0.9; } 100% { left: 115%; opacity: 0; } }
.fg-slash-sweep { pointer-events: none; position: absolute; top: -25%; bottom: -25%; width: 140px; transform: skewX(-20deg); background: linear-gradient(90deg, transparent, rgba(255,255,255,0.85) 45%, rgba(255,255,255,0.15) 60%, transparent); animation: fg-slash-sweep 0.8s ease-out forwards; }
`}</style>
      {/* O-BGM: オンライン対戦のトースト通知 (マッチング成立・試合開始・結果)。 */}
      {onlineToast && (
        <div className="pointer-events-none fixed left-1/2 top-16 z-50 -translate-x-1/2">
          <div className="fg-fade-up rounded-full bg-slate-900/90 px-4 py-2 text-sm font-bold text-white shadow-[0_8px_32px_rgba(0,0,0,0.5)] ring-1 ring-white/20">
            {onlineToast.text}
          </div>
        </div>
      )}
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="fg-font text-lg font-bold text-white">オンライン対戦</h3>
        <div className="flex items-center gap-2">
          {/* N-BGM: バックグラウンドマッチングのミニ表示 (待機中は画面右上に
              選択ファイターのストックアイコンと進捗バー。本家 SmashWiki
              「Background Matchmaking」)。待機中も他の操作ができる。 */}
          {qpStatus && phase === "lobby" && (
            <div className="hidden w-64 rounded-xl bg-white/5 px-2 py-1 sm:block">
              <QpWaitMini qpStatus={qpStatus} charId={charId} compact />
            </div>
          )}
          <FullscreenButton isFullscreen={isFullscreen} onToggle={toggleFullscreen} />
          <button
            type="button"
            onClick={() => setShowHelp(true)}
            className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-1 text-xs font-bold text-white/85 hover:bg-white/20 active:scale-95"
          >
            <Keyboard size={14} /> 操作方法
          </button>
          {!connected && !authFailed && (
            <span className="rounded-full bg-red-500/20 px-3 py-1 text-xs font-bold text-red-300">再接続中…</span>
          )}
          {authFailed && (
            <span className="rounded-full bg-red-500/20 px-3 py-1 text-xs font-bold text-red-300">要再ログイン</span>
          )}
        </div>
      </div>

      {authFailed ? (
        <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-red-400/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          <span>セッションの期限が切れました。再ログインするとオンライン対戦が使えます。</span>
          <a
            href="/login"
            className="shrink-0 rounded-full bg-white px-3 py-1.5 text-xs font-black text-gray-800 hover:bg-gray-100 active:scale-95"
          >
            ログインする
          </a>
        </div>
      ) : !connected && (
        <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-red-400/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          <span>接続が必要です。ログアウト→ログインし直すと直ることがあります。</span>
          <button
            type="button"
            onClick={() => { reconnectSocket(); setError(null); }}
            className="shrink-0 rounded-full bg-white px-3 py-1.5 text-xs font-black text-gray-800 hover:bg-gray-100 active:scale-95"
            title="ソケットを切断して繋ぎ直す"
          >
            再接続する
          </button>
        </div>
      )}
      {error && (
        <div className="mb-3 rounded-xl border border-yellow-400/40 bg-yellow-500/10 px-4 py-3 text-sm text-yellow-200">
          {error}
        </div>
      )}

      {phase === "lobby" && (
        <div className="space-y-4">
          {onBackToTitle && (
            <button
              type="button"
              onClick={handleBackToTitle}
              className="inline-flex items-center gap-1 rounded-full bg-white/10 px-4 py-2 text-xs font-bold text-white/85 hover:bg-white/20 active:scale-95"
            >
              ← タイトルに戻る
            </button>
          )}
          <p className="text-sm text-white/80">
            対戦コードを作って相手に送るか、もらったコードで参加します。対戦はサーバーで進行するので、どちらかが遅れても判定はズレません。
          </p>
          {/* D-06 (2026-11-26 UI監査): 入口ボタン (コード作成・参加) をロビー上部にも置く。
              旧: 開始バーはロビー最下部にしかなく、ステージ・キャラ21枚・ルール・アリーナformを
              全部スクロールしないと辿り着けなかった。下部の開始バーは選択内容の確認用として残す。
              sticky は使わない (S-SELECT-0: sticky bottom-0 だとキャラグリッドの下の行に被さり
              クリックできなくなるため)。下部バーと同じ state / ハンドラを使う。 */}
          <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-slate-900/95 p-2.5 ring-1 ring-white/20">
            <button
              type="button"
              onClick={() => { playOnlineSfx("confirm"); void handleCreate(); }}
              disabled={busy || !connected}
              className="game-btn-primary px-5 py-2.5 rounded-xl font-bold text-sm disabled:opacity-50"
            >
              {busy ? "作成中…" : READY_TO_FIGHT_LABEL}
            </button>
            <div className="flex min-w-[220px] flex-1 gap-2">
              <input
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
                placeholder="コードを入力 (例: K7Q2XA)"
                className="min-w-0 flex-1 rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white placeholder:text-white/70"
              />
              <button
                type="button"
                onClick={() => { playOnlineSfx("confirm"); void handleJoin(); }}
                disabled={busy || !connected || !joinCode}
                className="rounded-xl bg-white px-4 py-2 text-sm font-bold text-slate-900 disabled:opacity-50"
              >
                参加する
              </button>
            </div>
          </div>
          {/* P0-H: 切断ペナルティの警告 / 利用停止の残り時間。 */}
          {/* O-GRIEF: 放置・自滅による利用停止のときは文言を変える。 */}
          {penalty && (penalty.warning || typeof penalty.suspendedUntil === "number") && (
            <div className="rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-3 text-center text-sm font-bold text-amber-200">
              {typeof penalty.suspendedUntil === "number" && penalty.suspendedUntil > Date.now()
                ? penalty.grief
                  ? `放置や自滅が多いため、オンライン対戦はあと約${Math.max(1, Math.ceil((penalty.suspendedUntil - Date.now()) / 60000))}分できません。`
                  : `切断が多いため、オンライン対戦はあと約${Math.max(1, Math.ceil((penalty.suspendedUntil - Date.now()) / 60000))}分できません。`
                : penalty.warning || "切断が多いです。繰り返すと一時的にオンライン対戦ができなくなります。"}
            </div>
          )}
          {/* N-WARN-TIMING2: サーバーへ照会した利用停止ゲートの状態 (モード選択の
              時点で分かるようにする。離席中に課された停止もここで表示される)。
              penalty (保存値) とは別に、サーバーの最新状態を出す。 */}
          {gateInfo && (gateInfo.blocked || gateInfo.warning) && (
            <div className="rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-3 text-center text-sm font-bold text-amber-200">
              {gateInfo.blocked && typeof gateInfo.suspendedUntil === "number" && gateInfo.suspendedUntil > Date.now()
                ? `オンライン対戦はあと約${Math.max(1, Math.ceil((gateInfo.suspendedUntil - Date.now()) / 60000))}分できません（切断 ${gateInfo.disconnects}回・放置や自滅 ${gateInfo.griefs}回）。`
                : gateInfo.warningText || "切断や放置が多いです。繰り返すと一時的にオンライン対戦ができなくなります。"}
              <button type="button" onClick={refreshGateInfo} className="ml-2 rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-bold text-white/80 hover:bg-white/20 active:scale-95">更新</button>
            </div>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
          <div>
            <div className="mb-2 flex items-center justify-between">
              <div className="text-base font-black text-white">ステージ</div>
              <button
                type="button"
                onClick={() => pickStage(randomStageId(stageId))}
                className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95"
              >
                <Dices size={14} /> ランダム
              </button>
            </div>
            {/* 選択中のステージの大きなプレビュー (P1-9)。 */}
            <div className="mb-2 overflow-hidden rounded-2xl ring-2 ring-white/20">
              <StagePreview stageId={stageId} large />
              <div className="bg-black/40 px-3 py-2">
                <div className="text-sm font-black text-white">{getStageCached(stageId).name}</div>
                <div className="text-sm text-white/85">{stageDesc(getStageCached(stageId))}</div>
              </div>
            </div>
            {/* V-0906-NEW7: ステージ曲の選択 (本家: ステージ選択で曲を選べる)。
                選んだ曲はこのステージに保存され、試合開始時に流れる。 */}
            <div className="mt-2 flex items-center gap-2">
              <span className="text-sm font-bold text-white/85">曲</span>
              <select
                value={getStageMusic(stageId) ?? ""}
                onChange={(e) => {
                  const v = e.target.value || null;
                  setStageMusic(stageId, v);
                  if (v) applyStageMusic(stageId);
                  playOnlineSfx("cursor");
                }}
                className="min-w-0 flex-1 rounded-full bg-white/10 px-3 py-1.5 text-sm font-bold text-white"
                aria-label="ステージ曲"
              >
                <option value="">おまかせ（今の曲のまま）</option>
                {ALL_BGM_SONGS.map((s) => (
                  <option key={s.id} value={s.id}>{s.title}</option>
                ))}
              </select>
            </div>
            <StageSelectGrid stageId={stageId} onSelect={pickStage} />
            {/* O-NEW94: 特定ステージの第2・第3希望の選択 UI は廃止 (本家の
                クイックプレイに特定ステージの希望はない。形式希望は下の
                クイックプレイ欄の「ステージ形式」で選ぶ)。 */}
          </div>
          <div>
            <div className="mb-2 flex items-center justify-between">
              <div className="text-sm font-bold text-white">キャラクター</div>
              <button
                type="button"
                onClick={() => selectOnlineChar(randomCharId(charId))}
                disabled={!!qpStatus}
                className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Dices size={14} /> ランダム
              </button>
            </div>
            {/* N-QP-CHARLOCK: クイックプレイ待機中はキャラ選択ができない (本家は待機中にキャラを変える操作がない)。 */}
            {!!qpStatus && (
              <div className="mb-2 rounded-xl bg-amber-400/15 px-3 py-2 text-sm font-bold text-amber-200">クイックプレイ待機中のため、キャラは変更できません。</div>
            )}
            {/* 選択中キャラの大きな顔アップ (DRAWP-T1-9item3)。本家通り顔を大きく出す。 */}
            <div className="mb-2 flex items-center gap-3 rounded-2xl bg-white/5 p-3">
              <div className="relative shrink-0">
                <OnlinePortrait charId={charId} size={160} face filter={colorFilterFor(charId, myColor)} />
                <span className="absolute right-0 top-0"><SeriesBadge series={CHAR_SERIES[charId]} size={28} /></span>
              </div>
              <div className="min-w-0">
                <div className="fg-font text-lg font-black leading-tight text-white">{getCharacter(charId).name}</div>
                <div className="mt-0.5 text-xs text-white/80">{getCharacter(charId).nameEn} ・ {CHAR_SERIES[charId]}</div>
                <div className="mt-1 text-sm leading-snug text-white/85">{getCharacter(charId).desc}</div>
                {/* P1-1: 選んだキャラの戦闘力 (未プレイなら出ない)。 */}
                {ratingOf(charId) !== null && (
                  <div className="mt-1 text-xs font-bold text-amber-200 tabular-nums">戦闘力 {ratingOf(charId)?.toLocaleString()}</div>
                )}
                {/* O-RGSP: ロースター戦闘力 (全キャラの平均。未プレイは 1500 として計算)。 */}
                {rosterGsp !== null && (
                  <div className="mt-1 text-xs font-bold text-white/80 tabular-nums">ロースター戦闘力 {rosterGsp.toLocaleString()}</div>
                )}
                {/* O-ELITE-UI: 選んだキャラがエリート解放なら表示。 */}
                {eliteOf(charId) && (
                  <div className="mt-1 text-xs font-black text-amber-300">Elite — エリート解放キャラです</div>
                )}
              </div>
            </div>
            {/* カラー選択 (196F)。選んだ色は相手にも伝わる (fighter:start の colors)。 */}
            <div className="mb-2 flex items-center gap-2 rounded-2xl bg-white/5 px-3 py-2">
              <span className="text-sm font-bold text-white/85">カラー</span>
              <ColorSwatches charId={charId} value={myColor} onChange={setMyColor} />
              <span className="text-sm font-bold text-white/90">{colorNameFor(charId, myColor)}</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {CHARACTER_LIST.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => selectOnlineChar(c.id)}
                  onMouseEnter={() => hoverOnlineChar(c.id)}
                  onMouseLeave={() => setHoverChar((h) => (h === c.id ? null : h))}
                  disabled={!!qpStatus}
                  className={`relative rounded-xl px-3 py-2 text-left transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-60 ${charId === c.id ? "bg-white/15 ring-2 ring-yellow-300 scale-[1.03] shadow-[0_0_20px_rgba(255,214,10,0.4)]" : "bg-white/5 hover:bg-white/10 hover:scale-[1.02]"}${charId !== c.id && eliteOf(c.id) ? " ring-1 ring-amber-400/70" : ""}`}
                >
                  {/* 手カーソル (P1-7): 選択中のセルに常に表示、ホバー中のセルに追従。 */}
                  {charId === c.id && (
                    <span className="pointer-events-none absolute -left-1 -top-2 z-10"><HandCursor color="#ffd60a" size={30} port={mySlot ? String(mySlot) : "1"} /></span>
                  )}
                  {hoverChar === c.id && charId !== c.id && (
                    <span className="pointer-events-none absolute -left-1 -top-2 z-10 opacity-90"><HandCursor color="#ffd60a" size={30} port={mySlot ? String(mySlot) : "1"} /></span>
                  )}
                  {/* V-2106-16: 選んだキャラの目元にキラキラ (本家 Wii U のセレクト画面の
                      演出。Ultimate での有無は未確認のため控えめに 2 個だけ)。 */}
                  {charId === c.id && (
                    <>
                      <span className="fg-select-sparkle pointer-events-none absolute left-0 top-0 z-10 text-sm text-yellow-200">✦</span>
                      <span className="fg-select-sparkle pointer-events-none absolute right-1 top-4 z-10 text-xs text-white" style={{ animationDelay: "0.4s" }}>✦</span>
                    </>
                  )}
                  {charId === c.id && (
                    <span className="absolute right-2 top-2 z-10 rounded-full bg-yellow-300 px-2 py-0.5 text-xs font-black text-slate-900">選択中</span>
                  )}
                  <div className="flex items-center gap-2">
                    <span className="relative shrink-0">
                      {/* P0-G: 選択セルは読み込み済みの画像だけ表示 (未選択の14キャラは読まない)。 */}
                      <FighterRenderThumb charId={c.id} size={64} face load={false} />
                    </span>
                    <span className="min-w-0">
                      <span className="fg-font block truncate text-sm font-bold text-white">{c.name}</span>
                      <span className="mt-0.5 inline-block rounded-full bg-black/30 px-2 py-0.5 text-xs font-bold text-white">{SERIES_MARK[CHAR_SERIES[c.id]] ?? "?"} {CHAR_SERIES[c.id]}</span>
                      {/* P1-1: 自分のそのキャラの戦闘力 (未プレイなら出ない)。 */}
                      {ratingOf(c.id) !== null && (
                        <span className="ml-1 mt-0.5 inline-block rounded-full bg-amber-400/20 px-2 py-0.5 text-xs font-bold text-amber-200">戦闘力 {ratingOf(c.id)?.toLocaleString()}</span>
                      )}
                      {/* O-ELITE-UI: エリート解放キャラのハイライト (本家はセレクト画面でハイライト)。 */}
                      {eliteOf(c.id) && (
                        <span className="ml-1 mt-0.5 inline-block rounded-full bg-amber-400 px-2 py-0.5 text-xs font-black text-slate-900">Elite</span>
                      )}
                      {/* V-T1c: 前試合の KO スター (本家のセレクト画面の KO スターはその試合で取ったストック数。5 個まで表示し、6 個以上は ×N)。 */}
                      {koStars[c.id] > 0 && (
                        <span className="ml-1 mt-0.5 inline-block text-xs leading-none text-amber-300" title={`前試合のKO ${koStars[c.id]}`}>{"★".repeat(koStarsShown(koStars[c.id]))}{koStars[c.id] > 5 ? `×${koStars[c.id]}` : ""}</span>
                      )}
                    </span>
                  </div>
                  <div className="mt-1 text-xs leading-snug text-white/85">{c.desc}</div>
                </button>
              ))}
              <button
                key="random"
                type="button"
                title="ランダム（おまかせで選ぶ）"
                aria-label="ランダムで選ぶ"
                onClick={() => selectOnlineChar(randomCharId(charId))}
                disabled={!!qpStatus}
                className="relative rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-left transition active:scale-95 hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <div className="flex items-center gap-2">
                  <span className="flex h-16 w-16 shrink-0 items-center justify-center text-3xl font-black text-white">?</span>
                  <span className="text-sm font-bold text-white">ランダム</span>
                </div>
                <div className="mt-1 text-xs leading-snug text-white/85">おまかせで選ぶ</div>
              </button>
            </div>
          </div>
          </div>
          {/* ルール選択 (138 P0): オンラインもストック・制限時間を選べる。サーバー側の
              fighter:create ハンドラが stocks/timeLimit を読むようになったら有効になる
              (それまでは既定の 3ストック・時間なしで作られる。親がサーバー側を適用する)。
              V-2417-NEW1: ポーズ (Pausing) も部屋主のルール。既定 ON (本家既定は未確認のため ON と決めた)。 */}
          <div className="rounded-2xl bg-white/5 p-3">
            <div className="text-base font-black text-white">ルール</div>
            {/* S-2911-NEW154: 対戦形式 (本家 Time)。ローカル (FighterGame.tsx)
                と同じ文言・同じ挙動。タイム戦は無限ストックで、時間切れの勝敗は
                ポイント (KO数 − 自滅数) の単一スコアで決まり、同点はサドンデス。
                既定は 2:30 (制限時間の指定がなければサーバー側で 150秒)。 */}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-bold text-white/85">対戦形式</span>
              <button
                type="button"
                aria-pressed={!onlineTimeBattle} onClick={() => setOnlineTimeBattle(false)}
                className={`px-2.5 py-1 rounded-full font-bold ${!onlineTimeBattle ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white hover:bg-white/20"}`}
              >
                ストック戦
              </button>
              <button
                type="button"
                aria-pressed={onlineTimeBattle} onClick={() => { if (!onlineTimeBattle && onlineTimeLimit === 0) setOnlineTimeLimit(150); setOnlineTimeBattle(true); }}
                className={`px-2.5 py-1 rounded-full font-bold ${onlineTimeBattle ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white hover:bg-white/20"}`}
              >
                タイム戦
              </button>
              <span className="text-sm leading-relaxed text-white/90">{onlineTimeBattle ? "無限ストック。時間切れはポイント（KO数 − 自滅数）で決まり、同点はサドンデス。" : "ストックがなくなった負け。制限時間つきは時間切れでストック→蓄積%で決まる。"}</span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-bold text-white/85">ストック</span>
              {/* R-1906-NEW9: 1〜99 (本家通り)。99個のボタンは崩れるためセレクトにする。 */}
              <select value={onlineStocks} onChange={(e) => setOnlineStocks(Number(e.target.value))} disabled={onlineTimeBattle} className="rounded-full bg-white/10 px-3 py-1.5 text-sm font-bold text-white outline-none disabled:opacity-40" aria-label="ストック数">
                {Array.from({ length: 99 }, (_, i) => i + 1).map((n) => (<option key={n} value={n} className="text-slate-900">{n}</option>))}
              </select>
              {onlineTimeBattle && (<span className="text-sm leading-relaxed text-white/90">タイム戦では使いません（無限ストック）。</span>)}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-bold text-white/85">制限時間</span>
              {[
                { v: 0, label: "なし" },
                { v: 60, label: "1分" },
                { v: 90, label: "1:30" },
                { v: 120, label: "2分" },
                { v: 150, label: "2:30" },
                { v: 180, label: "3分" },
                { v: 300, label: "5分" },
                { v: 420, label: "7分" },
                { v: 540, label: "9分" },
                { v: 720, label: "12分" },
                { v: 5940, label: "99分" },
              ].map((o) => (
                <button
                  key={o.v}
                  type="button"
                  onClick={() => setOnlineTimeLimit(o.v)}
                  className={`px-2.5 py-1 rounded-full font-bold ${onlineTimeLimit === o.v ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white hover:bg-white/20"}`}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-bold text-white/85">体力制</span>
              {[
                { v: 0, label: "％制" },
                { v: 100, label: "100HP" },
                { v: 150, label: "150HP" },
                { v: 200, label: "200HP" },
                { v: 250, label: "250HP" },
                { v: 300, label: "300HP" },
              ].map((st) => (
                <button
                  key={st.v}
                  type="button"
                  onClick={() => setOnlineStaminaHp(st.v)}
                  className={`px-2.5 py-1 rounded-full font-bold ${onlineStaminaHp === st.v ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white hover:bg-white/20"}`}
                >
                  {st.label}
                </button>
              ))}
            </div>
            {/* N-FFA-58-2: 5〜8人も選べる (サーバー・エンジン対応済み。
                旧「準備中」注意書きは削除。5〜8人対戦の実機プレイは未確認)。 */}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-bold text-white/85">人数</span>
              <button type="button" aria-label="人数を減らす" onClick={() => setOnlinePlayerCount((n) => Math.max(2, n - 1))} disabled={onlinePlayerCount <= 2} className="px-2.5 py-1 rounded-full font-bold bg-white/10 text-white/80 hover:bg-white/20 disabled:opacity-40">－</button>
              <span className="px-1 font-bold text-white">{onlinePlayerCount}人</span>
              <button type="button" aria-label="人数を増やす" onClick={() => setOnlinePlayerCount((n) => Math.min(8, n + 1))} disabled={onlinePlayerCount >= 8} className="px-2.5 py-1 rounded-full font-bold bg-white/10 text-white/80 hover:bg-white/20 disabled:opacity-40">＋</button>
            </div>
            {/* N-HOSTSTAGE: アリーナのステージ種別 (本家: 種別のみ選ぶ)。 */}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-bold text-white/85">ステージ</span>
              {(Object.keys(STAGE_MODE_LABEL) as FighterStageMode[]).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setOnlineStageMode(v)}
                  className={`px-2.5 py-1 rounded-full font-bold ${onlineStageMode === v ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white hover:bg-white/20"}`}
                >
                  {STAGE_MODE_LABEL[v]}
                </button>
              ))}
            </div>
            {onlineStageMode !== "choice" && (
              <p className="mt-1 text-sm leading-snug text-white/80">ステージは試合開始時にランダムで決まります（上のステージ選択は使いません）。</p>
            )}
            <button
              type="button"
              onClick={() => setOnlineDetailRulesOpen((v) => !v)}
              aria-expanded={onlineDetailRulesOpen}
              className="mt-2 flex w-full items-center justify-between border-t border-white/10 pt-2 text-base font-black tracking-wide text-white active:scale-[0.99]"
            >
              <span>詳細設定</span>
              <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-bold text-white/85">{onlineDetailRulesOpen ? "閉じる ▲" : "開く ▼"}</span>
            </button>
            {onlineDetailRulesOpen && (<>
            {/* O-NEW84: ポーズはオンライン対戦では使えないため OFF で固定し、
                トグルは無効化する (本家スマブラSP のオンライン対戦にポーズはない)。 */}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-bold text-white/85">ポーズ</span>
              {[
                { v: true, label: "ON" },
                { v: false, label: "OFF" },
              ].map((o) => (
                <button
                  key={String(o.v)}
                  type="button"
                  disabled
                  onClick={() => setOnlinePausing(o.v)}
                  className={`px-2.5 py-1 rounded-full font-bold disabled:opacity-50 ${onlinePausing === o.v ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white hover:bg-white/20"}`}
                >
                  {o.label}
                </button>
              ))}
              <span className="text-sm text-white/80">オンライン対戦ではポーズはできません</span>
            </div>
            {/* N-QP-FSITEM / N-QP-TEAM: FSメーター・アイテム・チーム戦。 */}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-bold text-white/85">その他</span>
              <button
                type="button"
                onClick={() => setOnlineFsMeterOn((v) => !v)}
                className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${onlineFsMeterOn ? "bg-amber-400 text-slate-900" : "bg-white/10 text-white/80 hover:bg-white/20"}`}
              >
                {onlineFsMeterOn ? "FSメーター：オン" : "FSメーター：オフ"}
              </button>
              {/* S-2511-NEW2 (1106): アイテムは未実装のためトグルは無効化する。
                  フィールド自体は残し、ルール受け渡しは従来通り (ON でも出ない)。 */}
              <button
                type="button"
                disabled
                aria-disabled="true"
                title="アイテムは未実装のため選べません"
                className="cursor-not-allowed rounded-full bg-white/5 px-3 py-1.5 text-sm font-bold text-white/70"
              >
                アイテム：オフ（未実装）
              </button>
              {onlinePlayerCount === 4 && (
                <button
                  type="button"
                  onClick={() => setOnlineTeamMode((v) => !v)}
                  className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${onlineTeamMode ? "bg-amber-400 text-slate-900" : "bg-white/10 text-white/80 hover:bg-white/20"}`}
                >
                  {onlineTeamMode ? "チーム戦：オン（2v2）" : "チーム戦：オフ"}
                </button>
              )}
              {/* S-2211-02/03-B: ふっとび率・ハザード (サーバー対応済み)。 */}
              <span className="text-sm font-bold text-white/85">ふっとび率</span>
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.1}
                value={onlineLaunchRate}
                onChange={(e) => setOnlineLaunchRate(parseFloat(e.target.value))}
                className="w-32 accent-amber-300"
                aria-label="ふっとび率"
              />
              <span className="px-1 text-sm font-bold text-white">{onlineLaunchRate.toFixed(1)}倍</span>
              <button
                type="button"
                onClick={() => setOnlineHazardsOn((v) => !v)}
                className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${onlineHazardsOn ? "bg-amber-400 text-slate-900" : "bg-white/10 text-white/80 hover:bg-white/20"}`}
              >
                {onlineHazardsOn ? "ハザード：オン" : "ハザード：オフ"}
              </button>
            </div>
            {/* S-2511-NEW2 (1106): アイテムは未実装のためトグルを無効化した。
                旧ルールセット等から itemsOn=true が渡ってきても、エンジン側で
                未使用のため表示だけが残る。 */}
            <p className="mt-1 text-sm leading-relaxed text-white/90">アイテムは未実装のため選択できません（オンにしてもアイテムは出ません）。</p>
            {onlineTeamMode && onlinePlayerCount === 4 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-base font-black text-white">自分のチーム</span>
                {/* S-2511-NEW10 (1906): チーム色は 4 色 (本家 Team Battle: 赤・青・緑・黄)。 */}
                {TEAM_BADGE.map((tb, v) => (
                  <button
                    key={tb.label}
                    type="button"
                    onClick={() => setJoinTeam(v)}
                    className={`px-2.5 py-1 rounded-full font-bold ${joinTeam === v ? `${tb.bg} ${tb.text} ring-2 ring-white` : "bg-white/10 text-white hover:bg-white/20"}`}
                  >
                    {tb.label}チーム
                  </button>
                ))}
                {/* N-TEAM-ATK: チームのランダム割り振り (自分のチームをランダムで決める)。 */}
                <button
                  type="button"
                  onClick={() => setJoinTeam(Math.floor(Math.random() * 4))}
                  className="rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95"
                >
                  <Dices size={12} className="mr-1 inline" />ランダム
                </button>
                {/* N-TEAM-ATK: 味方攻撃のトグル (既定オフ。本家通り)。 */}
                <button
                  type="button"
                  onClick={() => setOnlineTeamAttack((v) => !v)}
                  className={`rounded-full px-2.5 py-1.5 text-sm font-bold transition active:scale-95 ${onlineTeamAttack ? "bg-red-600 text-white" : "bg-white/10 text-white/80 hover:bg-white/20"}`}
                >
                  {onlineTeamAttack ? "味方攻撃：オン" : "味方攻撃：オフ"}
                </button>
                <span className="text-sm leading-relaxed text-white/90">味方攻撃は既定オフ (本家通り)。オンにすると味方の攻撃も当たります。</span>
                {/* S-2511-NEW10 (1906): 味方の半透明切替 (本家 Ultimate: 味方を
                    半透明にするか切り替えられる。既定オン)。 */}
                <button
                  type="button"
                  onClick={() => setTeammateTranslucent((v) => !v)}
                  className={`rounded-full px-2.5 py-1.5 text-sm font-bold transition active:scale-95 ${teammateTranslucent ? "bg-sky-500 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white/80 hover:bg-white/20"}`}
                >
                  {teammateTranslucent ? "味方を半透明：オン" : "味方を半透明：オフ"}
                </button>
                <span className="text-sm leading-relaxed text-white/90">オンにすると味方が半透明で表示されます（本家通り）。</span>
              </div>
            )}
            {/* O-COOP-2: コード対戦でも協力プレイ (4人チーム戦のときだけ。
                クイックプレイと同じ onlineCoop / coopCharId の状態を使う)。 */}
            {onlineTeamMode && onlinePlayerCount === 4 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setOnlineCoop((v) => !v)}
                  className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${onlineCoop ? "bg-emerald-400 text-slate-900" : "bg-white/10 text-white/80 hover:bg-white/20"}`}
                >
                  {onlineCoop ? "協力プレイ：オン（2人で2v2）" : "協力プレイ：オフ"}
                </button>
                {onlineCoop && (
                  <>
                    <span className="text-sm font-bold text-white/85">2人目のキャラ</span>
                    <select
                      value={coopCharId}
                      onChange={(e) => setCoopCharId(e.target.value as CharacterId)}
                      className="rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white outline-none"
                    >
                      {CHARACTER_LIST.map((c) => (
                        <option key={c.id} value={c.id} className="text-slate-900">{getCharacter(c.id).name}</option>
                      ))}
                    </select>
                    <span className="text-sm leading-relaxed text-white/90">2人目は矢印キー＋Enter（シールド）で操作します</span>
                  </>
                )}
              </div>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-bold text-white/85">ダメージハンデ</span>
              {[0, 1].map((i) => (
                <label key={i} className="flex items-center gap-1 text-sm font-bold text-white">
                  {i === 0 ? "自分" : "相手"}
                  <select value={onlineHandicaps[i] ?? 0} onChange={(e) => { const next = [...onlineHandicaps]; next[i] = parseInt(e.target.value, 10); setOnlineHandicaps(next); }} className="rounded-full bg-white/10 px-2 py-1.5 text-sm font-bold text-white outline-none" aria-label={`${i === 0 ? "自分" : "相手"}のダメージハンデ`}>
                    {[0, 50, 100, 150, 200, 250, 300].map((d) => (<option key={d} value={d} className="text-slate-900">{d}%</option>))}
                  </select>
                </label>
              ))}
              <button type="button" onClick={() => setOnlineUnderdogBoost((v) => !v)} className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${onlineUnderdogBoost ? "bg-amber-400 text-slate-900" : "bg-white/10 text-white/80 hover:bg-white/20"}`}>
                {onlineUnderdogBoost ? "アンダードッグブースト：オン" : "アンダードッグブースト：オフ"}
              </button>
              <span className="text-sm leading-relaxed text-white/90">開始時のダメージ（0〜300%）。</span>
            </div>
            <label className="mt-2 block text-sm font-bold text-white/85">
              保存したルールセット
              <select value="" onChange={(e) => { const r = loadFighterRulesets().find((x) => x.name === e.target.value); if (r) { applyRulesetToCode(r); playOnlineSfx("confirm"); } }} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                <option value="" className="text-slate-900">ルールセットを選ぶ</option>
                {loadFighterRulesets().map((r) => (<option key={r.name} value={r.name} className="text-slate-900">{r.name}</option>))}
              </select>
            </label>
            </>)}
          </div>
          {/* クイックプレイ (P1-1): レートの近い相手と自動マッチ。 */}
          <div className="relative rounded-2xl bg-white/5 p-4">
            {/* V-1706-18: Elite タグはカードの右上隅 (本家: クイックプレイの選択肢には右上隅に「Elite」タグ)。 */}
            {eliteOf(charId) && <span className="absolute right-3 top-3 rounded-full bg-amber-400 px-2 py-0.5 text-xs font-black text-slate-900">Elite</span>}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-base font-black text-white">
                  クイックプレイ
                </div>
                <div className="mt-0.5 text-sm leading-relaxed text-white/85">
                  {onlineRuleAny
                    ? "ルールおまかせで広く相手を探します。対戦ルールは相手のルールになります。回線が不安定なときは入れません。"
                    : qpMode === "time"
                      ? "戦闘力の近い相手と自動で対戦します。下のルール（タイム制・2:00〜3:00）で探します。回線が不安定なときは入れません。"
                      : "戦闘力の近い相手と自動で対戦します。下のルール（ストック制・1〜3ストック・3〜7分）で探します。回線が不安定なときは入れません。"}
                </div>
                {/* O-NEW97: クイックプレイのルール選択はタイム制／ストック制の2系統
                    (本家 SmashWiki「Quickplay」: タイム制は 2:00/2:30/3:00・ストックなし、
                    ストック制は 1〜3本・3:00〜7:00)。モード切替で時間の選択肢が変わり、
                    無効な組み合わせ (ストック戦 2:00 等) は選べない。
                    体力制は現状維持。ルールおまかせのときは送らないため無効化する。 */}
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-white">ルール</span>
                  {([
                    { m: "stock" as const, label: "ストック制" },
                    { m: "time" as const, label: "タイム制" },
                  ]).map((o) => (
                    <button
                      key={o.m}
                      type="button"
                      disabled={onlineRuleAny}
                      aria-pressed={qpMode === o.m} onClick={() => setQpModeNormalized(o.m)}
                      className={`px-2.5 py-1 rounded-full font-bold disabled:opacity-40 ${qpMode === o.m ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}
                    >
                      {o.label}
                    </button>
                  ))}
                  <span className="ml-2 text-sm font-bold text-white">ストック</span>
                  {[1, 2, 3].map((n) => (
                    <button
                      key={n}
                      type="button"
                      disabled={onlineRuleAny || qpMode === "time"}
                      aria-pressed={qpStocks === n} onClick={() => setQpStocks(n)}
                      className={`px-2.5 py-1 rounded-full font-bold disabled:opacity-40 ${qpStocks === n ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}
                    >
                      {n}
                    </button>
                  ))}
                  <span className="ml-2 text-sm font-bold text-white/85">制限時間</span>
                  {(qpMode === "time"
                    ? [
                      { v: 120, label: "2分" },
                      { v: 150, label: "2分30秒" },
                      { v: 180, label: "3分" },
                    ]
                    : [
                      { v: 180, label: "3分" },
                      { v: 240, label: "4分" },
                      { v: 300, label: "5分" },
                      { v: 360, label: "6分" },
                      { v: 420, label: "7分" },
                    ]).map((o) => (
                    <button
                      key={o.v}
                      type="button"
                      disabled={onlineRuleAny}
                      aria-pressed={qpTimeLimit === o.v} onClick={() => setQpTimeLimit(o.v)}
                      className={`px-2.5 py-1 rounded-full font-bold disabled:opacity-40 ${qpTimeLimit === o.v ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-white">体力制</span>
                  {[
                    { v: 0, label: "％制" },
                    { v: 100, label: "100HP" },
                    { v: 150, label: "150HP" },
                    { v: 200, label: "200HP" },
                    { v: 250, label: "250HP" },
                    { v: 300, label: "300HP" },
                  ].map((st) => (
                    <button
                      key={st.v}
                      type="button"
                      disabled={onlineRuleAny}
                      aria-pressed={qpStaminaHp === st.v} onClick={() => setQpStaminaHp(st.v)}
                      className={`px-2.5 py-1 rounded-full font-bold disabled:opacity-40 ${qpStaminaHp === st.v ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>
                {/* N-STAGEFORM: ステージ形式の希望 (本家 Quickplay §Preferred rules)。
                    N-STAGEFORM-SB: 小戦場はステージ自体があるため対応。ルールおまかせのときは無効化する。 */}
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-white">ステージ形式</span>
                  {[
                    { v: "random", label: "ランダム" },
                    { v: "nogimmick", label: "ギミックなし" },
                    { v: "battlefield", label: "戦場化" },
                    { v: "omega", label: "終点化" },
                    { v: "smallbattle", label: "小戦場" },
                  ].map((o) => (
                    <button
                      key={o.v}
                      type="button"
                      disabled={onlineRuleAny}
                      aria-pressed={qpStageForm === o.v} onClick={() => setQpStageForm(o.v as FighterStageForm)}
                      className={`px-2.5 py-1 rounded-full font-bold disabled:opacity-40 ${qpStageForm === o.v ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
                {/* N-FFA-UI: クイックプレイの希望人数 (2/3/4)。
                    N-FFA-58: 5〜8人も選べるようにする (サーバー対応前は 1v1
                    扱いになる。対応後に 5〜8人乱闘が始まる)。 */}
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-white">人数</span>
                  {[2, 3, 4, 5, 6, 7, 8].map((n) => (
                    <button
                      key={n}
                      type="button"
                      disabled={onlineRuleAny}
                      aria-pressed={qpPlayerCount === n} onClick={() => setQpPlayerCount(n)}
                      className={`px-2.5 py-1 rounded-full font-bold disabled:opacity-40 ${qpPlayerCount === n ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}
                    >
                      {n}人
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setQpDetailRulesOpen((v) => !v)}
                  aria-expanded={qpDetailRulesOpen}
                  className="mt-2 flex w-full items-center justify-between border-t border-white/10 pt-2 text-base font-black tracking-wide text-white active:scale-[0.99]"
                >
                  <span>詳細設定</span>
                  <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-bold text-white/85">{qpDetailRulesOpen ? "閉じる ▲" : "開く ▼"}</span>
                </button>
                {qpDetailRulesOpen && (<>
                {/* N-QP-FSITEM / N-QP-TEAM: FSメーター・アイテム・チーム戦の希望。 */}
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-white">その他</span>
                  <button
                    type="button"
                    disabled={onlineRuleAny}
                    aria-pressed={qpFsMeterOn} onClick={() => setQpFsMeterOn((v) => !v)}
                    className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 disabled:opacity-40 ${qpFsMeterOn ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                  >
                    {qpFsMeterOn ? "FSメーター：オン" : "FSメーター：オフ"}
                  </button>
                  <button
                    type="button"
                    disabled={onlineRuleAny}
                    aria-pressed={qpItemsOn} onClick={() => setQpItemsOn((v) => !v)}
                    className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 disabled:opacity-40 ${qpItemsOn ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                  >
                    {qpItemsOn ? "アイテム：オン" : "アイテム：オフ"}
                  </button>
                  {qpPlayerCount === 4 && (
                    <button
                      type="button"
                      disabled={onlineRuleAny}
                      aria-pressed={qpTeamMode} onClick={() => setQpTeamMode((v) => !v)}
                      className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 disabled:opacity-40 ${qpTeamMode ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                    >
                      {qpTeamMode ? "チーム戦：オン（2v2）" : "チーム戦：オフ"}
                    </button>
                  )}
                  {/* O-COOP: 協力プレイ (同じ端末の2人目と組んで 2v2)。
                      4人チーム戦のときだけ使える。サーバー対応前はオンにしても
                      ソロ扱いになる (下の注意書きを参照)。 */}
                  {qpPlayerCount === 4 && qpTeamMode && (
                    <button
                      type="button"
                      disabled={onlineRuleAny}
                      aria-pressed={onlineCoop} onClick={() => setOnlineCoop((v) => !v)}
                      className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 disabled:opacity-40 ${onlineCoop ? "bg-emerald-400 text-slate-900" : "bg-white/10 text-white hover:bg-white/20"}`}
                    >
                      {onlineCoop ? "協力プレイ：オン（2人で2v2）" : "協力プレイ：オフ"}
                    </button>
                  )}
                  {/* S-2211-02/03-B: ふっとび率・ハザードの希望 (ルールおまかせのときは相手のルールになる)。 */}
                  <span className="text-sm font-bold text-white">ふっとび率</span>
                  <input
                    type="range"
                    min={0.5}
                    max={2}
                    step={0.1}
                    value={qpLaunchRate}
                    disabled={onlineRuleAny}
                    onChange={(e) => setQpLaunchRate(parseFloat(e.target.value))}
                    className="h-6 w-40 accent-amber-300 disabled:opacity-40"
                    aria-label="ふっとび率"
                  />
                  <span className="px-1 text-sm font-bold text-white">{qpLaunchRate.toFixed(1)}倍</span>
                  <button
                    type="button"
                    disabled={onlineRuleAny}
                    aria-pressed={qpHazardsOn} onClick={() => setQpHazardsOn((v) => !v)}
                    className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 disabled:opacity-40 ${qpHazardsOn ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                  >
                    {qpHazardsOn ? "ハザード：オン" : "ハザード：オフ"}
                  </button>
                </div>
                {onlineCoop && qpPlayerCount === 4 && qpTeamMode && !onlineRuleAny && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-bold text-white">2人目のキャラ</span>
                    <select
                      value={coopCharId}
                      onChange={(e) => setCoopCharId(e.target.value as CharacterId)}
                      className="rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white outline-none"
                    >
                      {CHARACTER_LIST.map((c) => (
                        <option key={c.id} value={c.id} className="text-slate-900">{getCharacter(c.id).name}</option>
                      ))}
                    </select>
                    <span className="text-sm leading-relaxed text-white/90">2人目は矢印キー＋Enter（シールド）で操作します</span>
                  </div>
                )}
                {qpItemsOn && !onlineRuleAny && (
                  <p className="mt-1 text-sm leading-relaxed text-white/90">アイテム自体はまだ実装されていないため、オンにしてもアイテムは出ません（ルールの表示のみ）。</p>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-white">ダメージハンデ（自分）</span>
                  <select value={qpHandicaps[0] ?? 0} onChange={(e) => setQpHandicaps([parseInt(e.target.value, 10), 0])} disabled={onlineRuleAny} className="rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white outline-none disabled:opacity-40" aria-label="自分のダメージハンデ">
                    {[0, 50, 100, 150, 200, 250, 300].map((d) => (<option key={d} value={d} className="text-slate-900">{d}%</option>))}
                  </select>
                  <button type="button" disabled={onlineRuleAny} aria-pressed={qpUnderdogBoost} onClick={() => setQpUnderdogBoost((v) => !v)} className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 disabled:opacity-40 ${qpUnderdogBoost ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}>
                    {qpUnderdogBoost ? "アンダードッグブースト：オン" : "アンダードッグブースト：オフ"}
                  </button>
                  <span className="text-sm leading-relaxed text-white/90">開始時のダメージ（0〜300%）。ルールおまかせのときは無効。</span>
                </div>
                <label className="mt-2 block text-sm font-bold text-white/90">
                  保存したルールセット
                  <select value="" onChange={(e) => { const r = loadFighterRulesets().find((x) => x.name === e.target.value); if (r) { applyRulesetToQuickplay(r); playOnlineSfx("confirm"); } }} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                    <option value="" className="text-slate-900">ルールセットを選ぶ</option>
                    {loadFighterRulesets().map((r) => (<option key={r.name} value={r.name} className="text-slate-900">{r.name}</option>))}
                  </select>
                </label>
                </>)}
                {/* O-QOFF: ルールおまかせのトグル (本家は優先ルールをオフにできる)。 */}
                <button
                  type="button"
                  aria-pressed={onlineRuleAny} onClick={() => setOnlineRuleAny((v) => !v)}
                  className={`mt-2 rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${onlineRuleAny ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                >
                  {onlineRuleAny ? "ルールおまかせ：オン" : "ルールおまかせ：オフ"}
                </button>
              </div>
              {qpStatus ? (
                <button
                  type="button"
                  onClick={handleQuickplayCancel}
                  className="rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white hover:bg-white/10"
                >
                  キャンセル
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleQuickplay}
                  disabled={busy || !connected}
                  className="game-btn-primary px-5 py-2.5 rounded-xl font-bold text-sm disabled:opacity-50"
                >
                  クイックプレイではじめる
                </button>
              )}
            </div>
            {qpStatus && (
              <div className="mt-2">
                {/* N-QP-WAITUI: 選択ファイターのストックアイコンとプログレスバー付きの待機表示
                    (本家 SmashWiki「Background Matchmaking」)。 */}
                <QpWaitMini qpStatus={qpStatus} charId={charId} />
                {typeof qpStatus.queueSize === "number" && qpStatus.queueSize <= 1 && (
                  <span className="mt-1 block text-xs font-normal text-white/70">いま待機している相手はいません。コードで友達を誘うか、しばらくお待ちください。</span>
                )}
              </div>
            )}
          </div>
          {/* N-TOUR: オンライントーナメントの情報パネル (固定ルール表の表示のみ。参加は未実装)。 */}
          <OnlineTourneyPanel />
          {/* ONL-NEW-13: 最近対戦した相手 (スマッシュタグ)。端末内に保存した対戦記録。 */}
          {smashTags.length > 0 && (
            <div className="rounded-2xl bg-white/5 p-3">
              <div className="flex items-center justify-between">
                <div className="text-xs font-bold text-white">最近対戦した相手</div>
                {/* N-TAG-ECON: ゴールド残高 (タグ売却・チャレンジ報酬・試合報酬で増える)。 */}
                <span className="text-xs font-black text-yellow-300">🪙 {gold.toLocaleString()} G</span>
              </div>
              <div className="mt-2 space-y-1">
                {smashTags.slice(0, 8).map((t) => (
                  <div key={t.id} className="flex items-center justify-between gap-2 text-xs text-white">
                    <span className="min-w-0 flex-1 truncate"><span className="font-bold text-white">{t.name}</span>（{t.charName}）</span>
                    <span className="shrink-0 tabular-nums">{t.wins}勝 {t.losses}敗{t.draws > 0 ? ` ${t.draws}分` : ""}</span>
                    <span className="shrink-0 text-white/75">{new Date(t.lastPlayedAt).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" })}</span>
                    {/* N-TAG-ECON: タグの売却 (本家: 12G から始まり 1 勝ごとに +10)。 */}
                    <button
                      type="button"
                      onClick={() => {
                        const r = sellSmashTag(t.id);
                        if (r.sold) {
                          setGold(r.gold);
                          setSmashTags(loadSmashTags());
                          showOnlineToast(`タグを売却しました (+${r.price} G)`);
                        }
                      }}
                      className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-amber-200 hover:bg-white/20 active:scale-95"
                      title={`売却で ${12 + 10 * t.wins} G`}
                    >
                      売却 {12 + 10 * t.wins} G
                    </button>
                  </div>
                ))}
              </div>
              {/* N-TAG-ECON: タグチャレンジ (本家: 5個で 1000SP / 10個で 2000SP / 50個で 3000SP。
                  xcord に SP はないため報酬はゴールドで払う)。 */}
              <div className="mt-3 border-t border-white/10 pt-2">
                <div className="text-[11px] font-bold text-white/70">タグチャレンジ（集めたタグ {smashTags.length}個）</div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {TAG_CHALLENGES.map((c) => {
                    const claimed = loadClaimedTagChallenges().includes(c.count);
                    const reached = smashTags.length >= c.count;
                    return (
                      <button
                        key={c.count}
                        type="button"
                        disabled={!reached || claimed}
                        onClick={() => {
                          const r = claimTagChallenge(c.count);
                          if (r.ok) {
                            setGold(r.gold);
                            showOnlineToast(`チャレンジ達成！ +${r.reward} G`);
                          }
                        }}
                        className={`rounded-full px-2.5 py-1 text-[11px] font-bold transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 ${claimed ? "bg-emerald-500/30 text-emerald-200" : reached ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white/70"}`}
                      >
                        {claimed ? `達成済み ${c.count}個` : `${c.count}個で ${c.reward.toLocaleString()} G`}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
          {/* N-REPLAY-ONL: 保存したオンラインリプレイ (スナップショット再生)。 */}
          {onlineReplays.length > 0 && (
            <div className="rounded-2xl bg-white/5 p-3">
              <div className="text-xs font-bold text-white">オンラインリプレイ</div>
              <div className="mt-2 space-y-1">
                {onlineReplays.map((r) => (
                  <div key={r.matchId} className="flex items-center justify-between gap-2 text-xs text-white">
                    <span className="min-w-0 flex-1 truncate">
                      {r.chars.map((c) => getCharacter(c.charId).name).join(" vs ")} ・ {new Date(r.recordedAt).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </span>
                    <span className="shrink-0 tabular-nums text-white/50">{Math.round(r.frames[r.frames.length - 1]?.t ?? 0)}秒</span>
                    <button
                      type="button"
                      onClick={() => startOnlineReplay(r)}
                      className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-white/20 active:scale-95"
                    >
                      再生
                    </button>
                    <button
                      type="button"
                      onClick={() => setOnlineReplays(deleteOnlineReplay(r.matchId))}
                      className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-red-300 hover:bg-white/20 active:scale-95"
                    >
                      削除
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
          {/* N-REPLAY-ONL2-2: 共有リプレイ (入力リプレイのアップロード一覧) と
              ファイルからの入力リプレイ再生。サーバーに上げたもの・最近のものが並ぶ。 */}
          <div className="rounded-2xl bg-white/5 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="text-xs font-bold text-white">共有リプレイ（入力リプレイ）</div>
              <button
                type="button"
                onClick={() => { void loadSharedReplays(); }}
                className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-white/20 active:scale-95"
              >
                一覧を更新
              </button>
              {/* N-0706-NEW8: ランダム観戦 (共有リプレイからランダムに1件選んで
                  観る。勝者予想・プレディクションポイント付き)。 */}
              <button
                type="button"
                onClick={() => { void handleSpecRandom(); }}
                disabled={specRandomBusy || !connected}
                className="rounded-full bg-amber-400 px-2 py-0.5 text-[10px] font-bold text-slate-900 hover:brightness-110 active:scale-95 disabled:opacity-50"
              >
                {specRandomBusy ? "選んでいます…" : "ランダム観戦"}
              </button>
              {specNoReplay && <span className="text-[11px] text-white/70">観戦できるリプレイがありません</span>}
              <button
                type="button"
                onClick={() => inputReplayFileRef.current?.click()}
                className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-white/20 active:scale-95"
              >
                ファイルから再生する
              </button>
              <input
                ref={inputReplayFileRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => { void onInputReplayFile(e.target.files?.[0]); e.target.value = ""; }}
              />
            </div>
            {sharedReplays === null ? (
              <p className="mt-1 text-[11px] text-white/50">「一覧を更新」を押すと共有リプレイが表示されます。結果画面から自分の試合をアップロードできます。</p>
            ) : sharedReplays.length === 0 ? (
              <p className="mt-1 text-[11px] text-white/50">共有リプレイはまだありません。</p>
            ) : (
              <div className="mt-2 space-y-1">
                {sharedReplays.map((r) => (
                  <div key={r.id} className="flex items-center justify-between gap-2 text-xs text-white/80">
                    <span className="min-w-0 flex-1 truncate">
                      {r.title ?? "共有リプレイ"} ・ {r.playerCount ?? 2}人 ・ {new Date(r.createdAt).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </span>
                    <button
                      type="button"
                      onClick={() => { void openSharedReplay(r.id); }}
                      className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-white/20 active:scale-95"
                    >
                      再生
                    </button>
                    {r.owner && (
                      <button
                        type="button"
                        onClick={() => { void removeSharedReplay(r.id); }}
                        className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-red-300 hover:bg-white/20 active:scale-95"
                      >
                        削除
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={sharedReplayOpenId}
                onChange={(e) => setSharedReplayOpenId(e.target.value.trim())}
                placeholder="共有IDで開く"
                className="w-40 rounded-full bg-white/10 px-2.5 py-1 text-xs font-bold text-white placeholder:text-white/70 outline-none"
              />
              <button
                type="button"
                disabled={!sharedReplayOpenId}
                onClick={() => { void openSharedReplay(sharedReplayOpenId); }}
                className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-white/20 active:scale-95 disabled:opacity-40"
              >
                IDで開く
              </button>
            </div>
          </div>
          {/* 開始バー: 選択内容と作成・参加ボタン。sticky にしないこと (S-SELECT-0:
              sticky bottom-0 だとキャラグリッドの下の行に被さりクリックできなくなる。
              ローカル側 (FighterGame) と同じ不具合)。 */}
          <div className="pt-2">
            <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-slate-900/95 p-2.5 ring-1 ring-white/20 shadow-[0_8px_32px_rgba(0,0,0,0.5)] backdrop-blur">
              <div className="min-w-0 flex-1 text-xs text-white/85">
                <span className="font-bold text-white">{getCharacter(charId).name}</span>
                <span className="text-white/50"> ・ </span>
                <span>{getStageCached(stageId).name}</span>
                <span className="text-white/50"> ・ </span>
                <span>{onlinePlayerCount}人・{onlineTimeBattle ? "タイム戦" : `${onlineStocks}ストック`}・{onlineTimeLimit === 0 ? "時間なし" : `${onlineTimeLimit / 60}分`}</span>
              </div>
              <button
                type="button"
                onClick={() => { playOnlineSfx("confirm"); void handleCreate(); }}
                disabled={busy || !connected}
                className="game-btn-primary px-5 py-2.5 rounded-xl font-bold text-sm transition hover:brightness-110 active:scale-[0.99] disabled:opacity-50"
              >
                {busy ? "作成中…" : READY_TO_FIGHT_LABEL}
              </button>
              <div className="flex min-w-[220px] flex-1 gap-2 sm:flex-none">
                <input
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
                  placeholder="コードを入力 (例: K7Q2XA)"
                  className="min-w-0 flex-1 rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white placeholder:text-white/70"
                />
                <button
                  type="button"
                  onClick={() => { playOnlineSfx("confirm"); void handleJoin(); }}
                  disabled={busy || !connected || !joinCode}
                  className="rounded-xl bg-white px-4 py-2 text-sm font-bold text-slate-900 disabled:opacity-50"
                >
                  参加する
                </button>
              </div>
            </div>
          </div>
          {/* N-ARENA: 専用部屋（バトルアリーナ）。本家と同じく、部屋を作る・
              コードで参加する・観戦するの3つの入口をここにまとめる。 */}
          <div className="rounded-2xl border border-amber-400/30 bg-amber-500/5 p-4">
            <div className="text-base font-black text-amber-200">専用部屋（バトルアリーナ）</div>
            <p className="mt-0.5 text-sm leading-relaxed text-white/85">ホストがルールを決めて部屋を作り、コードで参加・観戦できます。観戦は試合に入らず、試合をそのまま見られます。</p>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {/* S-2911-NEW154: 対戦形式 (本家 Time)。ローカルと同じ文言・同じ挙動。
                  タイム戦は無限ストックで、時間切れの勝敗はポイント (KO数 − 自滅数)
                  の単一スコアで決まり、同点はサドンデス。既定は 2:30。 */}
              <label className="block text-sm font-bold text-white">
                対戦形式
                <select value={arenaTimeBattle ? "time" : "stock"} onChange={(e) => { const v = e.target.value === "time"; if (v && arenaTimeLimit === 0) setArenaTimeLimit(150); setArenaTimeBattle(v); }} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                  <option value="stock" className="text-slate-900">ストック戦</option>
                  <option value="time" className="text-slate-900">タイム戦</option>
                </select>
              </label>
              <label className="block text-sm font-bold text-white">
                ストック
                <select value={arenaStocks} onChange={(e) => setArenaStocks(Number(e.target.value))} disabled={arenaTimeBattle} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white disabled:opacity-40">
                  {Array.from({ length: 99 }, (_, i) => i + 1).map((n) => (<option key={n} value={n} className="text-slate-900">{n}本</option>))}
                </select>
              </label>
              <label className="block text-sm font-bold text-white">
                制限時間
                <select value={arenaTimeLimit} onChange={(e) => setArenaTimeLimit(Number(e.target.value))} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                  {[0, 60, 90, 120, 150, 180, 240, 300, 420, 600, 720, 5940].map((n) => (<option key={n} value={n} className="text-slate-900">{n === 0 ? "時間なし" : n === 90 ? "1:30" : n === 150 ? "2:30" : n === 5940 ? "99分" : `${n / 60}分`}</option>))}
                </select>
              </label>
              <label className="block text-sm font-bold text-white">
                ステージ
                <select value={arenaStageMode} onChange={(e) => setArenaStageMode(e.target.value as FighterStageMode)} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                  {(Object.keys(STAGE_MODE_LABEL) as FighterStageMode[]).map((v) => (<option key={v} value={v} className="text-slate-900">{STAGE_MODE_LABEL[v]}</option>))}
                </select>
              </label>
              <label className="block text-sm font-bold text-white">
                対戦人数
                <select value={arenaMaxPlayers} onChange={(e) => setArenaMaxPlayers(Number(e.target.value))} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                  {[2, 3, 4].map((n) => (<option key={n} value={n} className="text-slate-900">{n}人</option>))}
                </select>
              </label>
              <label className="block text-sm font-bold text-white">
                観戦上限
                <select value={arenaMaxSpectators} onChange={(e) => setArenaMaxSpectators(Number(e.target.value))} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                  {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => (<option key={n} value={n} className="text-slate-900">{n}人</option>))}
                </select>
              </label>
              {/* N-2306-NEW1: ローテーション (試合後の入れ替えルール)。 */}
              <label className="block text-sm font-bold text-white">
                ローテーション
                <select value={arenaRotation} onChange={(e) => setArenaRotation(e.target.value as FighterArenaRotation)} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                  {ARENA_ROTATION_OPTIONS.map((v) => (<option key={v} value={v} className="text-slate-900">{ARENA_ROTATION_LABELS[v]}</option>))}
                </select>
              </label>
              {/* N-2306-NEW5: アリーナのタイプ (N-0706-NEW5 で本家の7種に拡張。
                  入場制限があるのは初心者のみ・エリートのみだけで、他の5種はラベル)。 */}
              <label className="block text-sm font-bold text-white">
                参加タイプ
                <select value={arenaType} onChange={(e) => setArenaType(e.target.value as FighterArenaType)} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                  {ARENA_TYPE_OPTIONS.map((v) => (<option key={v} value={v} className="text-slate-900">{ARENA_TYPE_LABELS[v]}</option>))}
                </select>
                <span className="mt-0.5 block text-xs font-normal text-white/80">入場制限があるのは「初心者のみ」「エリートのみ」だけです（他は表示ラベル）。</span>
              </label>
              {/* N-0706-NEW6: 部屋BGM (ロビー曲)。既存のサイトBGMから選ぶ。 */}
              <label className="block text-sm font-bold text-white">
                部屋のBGM（ロビー曲）
                <select value={arenaBgm} onChange={(e) => setArenaBgm(e.target.value)} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                  {ARENA_BGM_OPTIONS.map((o) => (<option key={o.id} value={o.id} className="text-slate-900">{o.artist ? `${o.title} (${o.artist})` : o.title}</option>))}
                </select>
                <span className="mt-0.5 block text-xs font-normal text-white/80">ロビー画面で流れます（試合中のBGMではありません）。</span>
              </label>
              {/* N-0706-NEW7: ボイスチャット (アリーナ内でマイク通話できるか)。 */}
              <label className="block text-sm font-bold text-white">
                ボイスチャット
                <select value={arenaVoiceEnabled ? "on" : "off"} onChange={(e) => setArenaVoiceEnabled(e.target.value === "on")} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                  <option value="off" className="text-slate-900">オフ</option>
                  <option value="on" className="text-slate-900">オン（参加者がマイクで話せます）</option>
                </select>
              </label>
              <label className="block text-sm font-bold text-white">
                パスワード（任意・数字のみ）
                <input
                  value={arenaPassword}
                  onChange={(e) => setArenaPassword(e.target.value.replace(/[^0-9]/g, "").slice(0, 8))}
                  placeholder="なし"
                  inputMode="numeric"
                  className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white placeholder:text-white/70"
                />
              </label>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
              <label className="block text-sm font-bold text-white">
                先に○勝
                <select value={arenaFirstTo} onChange={(e) => setArenaFirstTo(Number(e.target.value))} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                  {[0, 2, 3, 5].map((n) => (<option key={n} value={n} className="text-slate-900">{n === 0 ? "なし" : `先に${n}勝`}</option>))}
                </select>
              </label>
              <label className="block text-sm font-bold text-white">
                アンダードッグブースト
                <select value={arenaUnderdogBoost ? "on" : "off"} onChange={(e) => setArenaUnderdogBoost(e.target.value === "on")} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                  <option value="off" className="text-slate-900">オフ</option>
                  <option value="on" className="text-slate-900">オン（負けている側が少し強くなります）</option>
                </select>
              </label>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-bold text-white">ダメージハンデ</span>
              {[0, 1, 2, 3].map((i) => (
                <label key={i} className="flex items-center gap-1 text-sm font-bold text-white">
                  P{i + 1}
                  <select value={arenaHandicaps[i] ?? 0} onChange={(e) => { const next = [...arenaHandicaps]; next[i] = Number(e.target.value); setArenaHandicaps(next); }} className="rounded-full border border-white/25 bg-white/10 px-2 py-1.5 text-sm font-bold text-white outline-none" aria-label={`P${i + 1}のダメージハンデ`}>
                    {[0, 50, 100, 150, 200, 250, 300].map((d) => (<option key={d} value={d} className="text-slate-900">{d}%</option>))}
                  </select>
                </label>
              ))}
              <span className="text-xs text-white/80">開始時のダメージ（0〜300%）。</span>
            </div>
            <label className="mt-2 block text-xs font-bold text-white/70">
              保存したルールセット
              <select value="" onChange={(e) => { const r = loadFighterRulesets().find((x) => x.name === e.target.value); if (r) { applyRulesetToArena(r); playOnlineSfx("confirm"); } }} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                <option value="" className="text-slate-900">ルールセットを選ぶ</option>
                {loadFighterRulesets().map((r) => (<option key={r.name} value={r.name} className="text-slate-900">{r.name}</option>))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => { playOnlineSfx("confirm"); void handleCreateArena(); }}
              disabled={busy || !connected}
              className="game-btn-primary mt-3 px-5 py-2.5 rounded-xl font-bold text-sm disabled:opacity-50"
            >
              {busy ? "作成中…" : "専用部屋を作る"}
            </button>
            <div className="mt-4 border-t border-white/10 pt-3">
              <div className="text-sm font-bold text-white">コードで参加・観戦する</div>
              <div className="mt-2 flex flex-wrap gap-2">
                <input
                  value={arenaJoinCode}
                  onChange={(e) => { setArenaJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6)); setArenaInfo(null); }}
                  placeholder="コードを入力 (例: K7Q2XA)"
                  className="min-w-0 flex-1 rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white placeholder:text-white/70"
                />
                <input
                  value={arenaJoinPassword}
                  onChange={(e) => setArenaJoinPassword(e.target.value.replace(/[^0-9]/g, "").slice(0, 8))}
                  placeholder="パスワード (あれば)"
                  inputMode="numeric"
                  className="w-36 rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white placeholder:text-white/70"
                />
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => { void handleArenaInfoCheck(); }}
                  disabled={arenaInfoBusy || !connected || !arenaJoinCode}
                  className="rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white/80 hover:bg-white/10 disabled:opacity-50"
                >
                  {arenaInfoBusy ? "確認中…" : "部屋を確認"}
                </button>
                <button
                  type="button"
                  onClick={() => { playOnlineSfx("confirm"); void handleJoinArena(); }}
                  disabled={busy || !connected || !arenaJoinCode}
                  className="rounded-xl bg-white px-4 py-2 text-sm font-bold text-slate-900 disabled:opacity-50"
                >
                  参加する
                </button>
                <button
                  type="button"
                  onClick={() => { playOnlineSfx("confirm"); void handleSpectate(); }}
                  disabled={busy || !connected || !arenaJoinCode}
                  className="rounded-xl bg-amber-400 px-4 py-2 text-sm font-bold text-slate-900 disabled:opacity-50"
                >
                  観戦する
                </button>
              </div>
              {arenaInfo && arenaInfo.exists && (
                <div className="mt-3 rounded-xl bg-white/5 p-3 text-left text-xs text-white/80">
                  <div>ホスト：{arenaInfo.hostName ?? "—"}{arenaInfo.status ? ` ・ 状態：${arenaInfo.status}` : ""}</div>
                  <div>参加者：{(arenaInfo.players ?? []).map((p) => p.name).join("、") || "—"}</div>
                  {arenaInfo.rules && (
                    <div>
                      ルール：{arenaInfo.rules.stocks}ストック・{arenaInfo.rules.timeLimit === 0 ? "時間なし" : `${arenaInfo.rules.timeLimit / 60}分`}・ステージ：{STAGE_MODE_LABEL[arenaInfo.rules.stageMode] ?? "ランダム"}・{arenaInfo.rules.maxPlayers}人{arenaInfo.rules.firstTo ? `・先に${arenaInfo.rules.firstTo}勝` : ""}
                      {arenaInfo.rules.rotation ? `・ローテーション：${ARENA_ROTATION_LABELS[arenaInfo.rules.rotation]}` : ""}
                      {arenaInfo.rules.arenaType ? `・タイプ：${ARENA_TYPE_LABELS[arenaInfo.rules.arenaType]}${arenaTypeHasGate(arenaInfo.rules.arenaType) ? "（入場制限あり）" : ""}` : ""}
                      {arenaInfo.rules.bgm ? `・ロビー曲：${arenaBgmLabel(arenaInfo.rules.bgm)}` : ""}
                      {arenaInfo.rules.voiceEnabled ? "・ボイスチャット：オン" : ""}
                    </div>
                  )}
                  <div>観戦者：{arenaInfo.spectatorCount ?? 0}/{arenaInfo.maxSpectators ?? arenaInfo.rules?.maxSpectators ?? 8}人</div>
                  {/* N-2306-NEW1/3: 待機列・試合数。 */}
                  {(arenaInfo.waitingQueue?.length ?? 0) > 0 && (
                    <div>待機列：{arenaInfo.waitingQueue!.map((q) => `${q.position}番 ${q.name}`).join("、")}</div>
                  )}
                  {(arenaInfo.arenaBattles ?? 0) > 0 && (
                    <div>試合数：{arenaInfo.arenaBattles}試合</div>
                  )}
                </div>
              )}
            </div>
            {/* O-NEW85: 公開アリーナ一覧 (サーバーの fighter:list-arenas を呼ぶ)。 */}
            <div className="mt-4 border-t border-white/10 pt-3">
              <div className="text-sm font-bold text-white">公開アリーナ</div>
              <p className="mt-0.5 text-xs text-white/70">公開中の部屋と、フレンドの部屋を一覧で見られます。パスワード付きの部屋は一覧の行でパスワードを入れて参加できます。</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <label className="block text-xs font-bold text-white">
                  タイプ
                  <select value={arenaListType} onChange={(e) => setArenaListType(e.target.value as FighterArenaType | "")} className="mt-1 rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                    <option value="" className="text-slate-900">すべて</option>
                    {ARENA_TYPE_OPTIONS.map((v) => (<option key={v} value={v} className="text-slate-900">{ARENA_TYPE_LABELS[v]}</option>))}
                  </select>
                </label>
                <label className="block text-xs font-bold text-white">
                  対戦人数
                  <select value={arenaListMaxPlayers === "" ? "" : String(arenaListMaxPlayers)} onChange={(e) => setArenaListMaxPlayers(e.target.value === "" ? "" : Number(e.target.value))} className="mt-1 rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                    <option value="" className="text-slate-900">すべて</option>
                    {[2, 3, 4, 5, 6, 7, 8].map((n) => (<option key={n} value={n} className="text-slate-900">{n}人</option>))}
                  </select>
                </label>
                <label className="block text-xs font-bold text-white">
                  チーム戦
                  <select value={arenaListTeam} onChange={(e) => setArenaListTeam(e.target.value as "" | "on" | "off")} className="mt-1 rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                    <option value="" className="text-slate-900">すべて</option>
                    <option value="on" className="text-slate-900">チーム戦のみ</option>
                    <option value="off" className="text-slate-900">チーム戦以外</option>
                  </select>
                </label>
                <button
                  type="button"
                  onClick={() => { void refreshArenaList(); }}
                  disabled={arenaListBusy || !connected}
                  className="self-end rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white/80 hover:bg-white/10 disabled:opacity-50"
                >
                  {arenaListBusy ? "取得中…" : "一覧を更新"}
                </button>
              </div>
              {arenaListError && (<p className="mt-2 text-xs text-red-300">{arenaListError}</p>)}
              {arenaListPublic.length === 0 && arenaListFriends.length === 0 && !arenaListBusy && !arenaListError && (
                <p className="mt-2 text-xs text-white/70">まだ一覧がありません。「一覧を更新」を押してください。</p>
              )}
              {arenaListFriends.length > 0 && (
                <>
                  <div className="mt-3 text-xs font-bold text-white/80">フレンドのアリーナ</div>
                  {arenaListFriends.map((e) => renderArenaListRow(e, true))}
                </>
              )}
              {arenaListPublic.length > 0 && (
                <>
                  <div className="mt-3 text-xs font-bold text-white/80">公開中のアリーナ</div>
                  {arenaListPublic.map((e) => renderArenaListRow(e, false))}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {showHelp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="操作方法">
          <div className="absolute inset-0 bg-black/70" onClick={() => setShowHelp(false)} />
          <div className="relative max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-3xl bg-slate-900 p-4 ring-1 ring-white/20">
            <div className="flex items-center justify-between">
              <div className="text-lg font-black text-white">操作方法</div>
              <button type="button" onClick={() => setShowHelp(false)} aria-label="閉じる" className="rounded-full bg-white/10 p-1.5 text-white hover:bg-white/20">
                <X size={16} />
              </button>
            </div>
            <div className="mt-3 text-sm">
              <ControlsLegend />
            </div>
            <PadConfigSection padName={padName} mapping={padMapping} rebindAction={rebindAction} onRebind={setRebindAction} onReset={resetPadMapping} />
            <ControlSettingsSection tapJump={ctlSettings.tapJump} stickSensitivity={ctlSettings.stickSensitivity} abSmash={ctlSettings.abSmash} rumble={ctlSettings.rumble} onChange={updateCtlSettings} />
            <button
              type="button"
              onClick={() => setShowMoves((v) => !v)}
              className="mt-3 rounded-full bg-white/10 px-3 py-1.5 text-sm font-bold text-white hover:bg-white/20"
            >
              {showMoves ? "わざリストを閉じる" : `${getCharacter(charId).name} のわざリストを見る (発生フレーム付き)`}
            </button>
            {showMoves && (
              <div className="rounded-2xl border border-white/15 bg-white/5 p-4 mt-2 text-sm">
                <div className="mb-1 text-sm font-bold text-white">{getCharacter(charId).name} のわざ</div>
                <MoveList charId={charId} />
              </div>
            )}
          </div>
        </div>
      )}

      {/* O-NEW90: 通報モーダル (理由5つ＋任意の詳細500字まで。showHelp と同じ簡易モーダル)。 */}
      {reportTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="通報">
          <div className="absolute inset-0 bg-black/70" onClick={() => { if (!reportBusy) setReportTarget(null); }} />
          <div className="relative max-h-[85vh] w-full max-w-md overflow-y-auto rounded-3xl bg-slate-900 p-4 ring-1 ring-white/20">
            <div className="flex items-center justify-between">
              <div className="text-lg font-black text-white">{reportTarget.name} を通報</div>
              <button type="button" onClick={() => setReportTarget(null)} aria-label="閉じる" disabled={reportBusy} className="rounded-full bg-white/10 p-1.5 text-white hover:bg-white/20 disabled:opacity-50">
                <X size={16} />
              </button>
            </div>
            <div className="mt-3 space-y-2">
              {FIGHTER_REPORT_REASONS.map((r) => (
                <label key={r} className="flex items-center gap-2 rounded-xl bg-white/5 px-3 py-2 text-sm font-bold text-white">
                  <input type="radio" name="fighter-report-reason" checked={reportReason === r} onChange={() => setReportReason(r)} className="accent-amber-400" />
                  {r}
                </label>
              ))}
            </div>
            <textarea
              value={reportDetails}
              onChange={(e) => setReportDetails(e.target.value.slice(0, 500))}
              placeholder="詳細（任意・500字まで）"
              rows={3}
              className="mt-3 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white placeholder:text-white/70"
            />
            <div className="mt-1 text-right text-xs text-white/60">{reportDetails.length}/500</div>
            {reportError && <p className="mt-2 text-sm text-red-300">{reportError}</p>}
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => setReportTarget(null)} disabled={reportBusy} className="flex-1 rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white/80 hover:bg-white/10 disabled:opacity-50">
                キャンセル
              </button>
              <button type="button" onClick={() => { void handleSubmitReport(); }} disabled={reportBusy || !connected} className="flex-1 rounded-xl bg-white px-4 py-2 text-sm font-bold text-slate-900 disabled:opacity-50">
                {reportBusy ? "送信中…" : "通報する"}
              </button>
            </div>
          </div>
        </div>
      )}

      {phase === "waiting" && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-white/15 bg-white/5 p-4 text-center">
            <div className="text-sm text-white/70">対戦コード</div>
            <div className="my-1 text-4xl font-black tracking-[0.3em] text-white">{matchCode}</div>
            <div className="break-all text-xs text-white/60">{matchUrl}</div>
            <button
              type="button"
              onClick={handleCopy}
              className="mt-3 rounded-full bg-white px-5 py-2 text-sm font-bold text-slate-900"
            >
              {copied ? "コピーしました ✓" : "招待リンクをコピー"}
            </button>
            {/* O-NEW94: 自分のステージ希望 (第1希望のみ。第2・第3希望は廃止)。 */}
            <p className="mt-3 text-xs text-white/70">
              ステージ希望：{getStageCached(stageId).name}
            </p>
            {/* V-2417-NEW1: この部屋のルール (ポーズの on/off を参加者にも見せる)。 */}
            <p className="mt-1 text-xs text-white/70">
              ルール：{onlineTimeBattle ? "タイム戦" : `${onlineStocks}ストック`}・{onlineTimeLimit === 0 ? "時間なし" : `${onlineTimeLimit / 60}分`}・ポーズ{onlinePausing ? "ON" : "OFF"}
            </p>
            {/* N-FFA-UI: ロビーの参加者一覧 (fighter:lobby で更新)。 */}
            {lobbyPlayers && (
              <div className="mt-3 rounded-xl bg-white/5 p-3 text-left">
                <div className="text-xs font-bold text-white/80">
                  参加者 {lobbyPlayers.players.filter((p) => p).length}/{lobbyPlayers.maxPlayers}人
                  {lobbyPlayers.stageMode ? ` ・ ステージ：${STAGE_MODE_LABEL[lobbyPlayers.stageMode] ?? "ランダム"}` : ""}
                  {lobbyPlayers.teamMode ? " ・ チーム戦（2v2）" : ""}
                </div>
                <div className="mt-1 space-y-0.5">
                  {lobbyPlayers.players.map((p, i) => (
                    <div key={i} className="flex items-center justify-between gap-2 text-xs text-white/80">
                      <span>{p ? `${p.slot}P ${p.name}` : `${i + 1}P （募集中）`}</span>
                      {/* O-NEW90: 通報 (自分以外・userId がある場合。キックとは間隔を空けて誤タップを防ぐ)。 */}
                      <div className="flex items-center gap-2">
                        {p && p.userId && p.slot !== mySlot && (
                          <button
                            type="button"
                            onClick={() => { setReportTarget({ userId: p.userId as string, name: p.name }); setReportDetails(""); setReportError(null); }}
                            className="rounded-full bg-white/10 px-2.5 py-1 text-xs font-bold text-white/80 hover:bg-white/20 active:scale-95"
                          >
                            通報
                          </button>
                        )}
                        {/* N-ARENA: ホストは各参加者をキックできる (自分以外・userId がある場合)。 */}
                        {isArenaHost && p && p.userId && p.slot !== mySlot && (
                          <button
                            type="button"
                            onClick={() => { void handleArenaKick(p.userId as string); }}
                            className="rounded-full bg-red-500/20 px-2.5 py-1 text-xs font-bold text-red-300 hover:bg-red-500/30 active:scale-95"
                          >
                            キック
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                {/* N-ARENA: 観戦者一覧と人数 (fighter:lobby / fighter:arena-update で更新)。 */}
                {((lobbyPlayers.spectators ?? []).length > 0 || (lobbyPlayers.spectatorCount ?? 0) > 0 || arenaUpdate) && (
                  <div className="mt-2 text-xs text-white/80">
                    <div className="font-bold text-white/80">観戦者 {lobbyPlayers.spectatorCount ?? arenaUpdate?.spectatorCount ?? 0}人</div>
                    {((lobbyPlayers.spectators ?? arenaUpdate?.spectators ?? []).length > 0) && (
                      <div className="mt-0.5 text-white/60">{(lobbyPlayers.spectators ?? arenaUpdate?.spectators ?? []).join("、")}</div>
                    )}
                  </div>
                )}
                {/* N-ARENA: 部屋のルール表示。 */}
                {arenaRules && (
                  <div className="mt-2 text-xs text-white/70">
                    ルール：{arenaRules.timeBattle ? "タイム戦" : `${arenaRules.stocks}ストック`}・{arenaRules.timeLimit === 0 ? "時間なし" : `${arenaRules.timeLimit / 60}分`}・ステージ：{STAGE_MODE_LABEL[arenaRules.stageMode] ?? "ランダム"}・{arenaRules.maxPlayers}人{arenaRules.firstTo ? `・先に${arenaRules.firstTo}勝` : ""}・観戦上限{arenaRules.maxSpectators}人
                    ・ローテーション：{ARENA_ROTATION_LABELS[arenaRules.rotation ?? "bottom-one-leaves"]}・タイプ：{ARENA_TYPE_LABELS[arenaRules.arenaType ?? "open"]}
                    {arenaRules.bgm ? `・ロビー曲：${arenaBgmLabel(arenaRules.bgm)}` : ""}
                    {arenaRules.voiceEnabled ? "・ボイスチャット：オン" : ""}
                    {arenaBattles > 0 ? `・${arenaBattles}試合目` : ""}
                  </div>
                )}
                {/* N-0706-NEW7: アリーナのボイスチャット (参加者向け。voiceEnabled の
                    部屋だけ表示。観戦者には出さない。アリーナを離れたら leave が送られる)。 */}
                {arenaRules?.voiceEnabled && !spectating && (
                  <div className="mt-2 rounded-xl bg-white/5 p-3 text-left">
                    <div className="text-xs font-bold text-white/80">ボイスチャット</div>
                    {!arenaVoiceJoined ? (
                      <div className="mt-2">
                        <button
                          type="button"
                          onClick={() => { void handleJoinArenaVoice(); }}
                          disabled={arenaVoiceBusy || !connected}
                          className="rounded-full bg-emerald-400 px-4 py-1.5 text-xs font-bold text-slate-900 disabled:opacity-50"
                        >
                          {arenaVoiceBusy ? "参加中…" : "ボイスチャットに参加する"}
                        </button>
                        <p className="mt-1 text-xs text-white/80">マイクを使います。参加すると他の参加者に声が届きます。</p>
                        {arenaVoiceError && <p className="mt-1 text-xs text-red-300">{arenaVoiceError}</p>}
                      </div>
                    ) : (
                      <div className="mt-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={handleToggleArenaVoiceMic}
                            className={`rounded-full px-4 py-1.5 text-xs font-bold active:scale-95 ${arenaVoiceMuted ? "bg-red-400 text-slate-900" : "bg-emerald-400 text-slate-900"}`}
                          >
                            {arenaVoiceMuted ? "マイク：オフ（タップでオン）" : "マイク：オン（タップでミュート）"}
                          </button>
                          <button
                            type="button"
                            onClick={leaveArenaVoiceUi}
                            className="rounded-full bg-white/10 px-3 py-1.5 text-xs font-bold text-white hover:bg-white/20 active:scale-95"
                          >
                            ボイスから抜ける
                          </button>
                        </div>
                        <div className="mt-2 text-xs text-white/80">
                          <div className="font-bold text-white/80">参加者 {arenaVoicePeers.length + 1}人（自分含む）</div>
                          <div className="mt-0.5 space-y-0.5">
                            <div>あなた {arenaVoiceMuted ? "・ミュート中" : "・話し中"}</div>
                            {arenaVoicePeers.map((p) => (
                              <div key={p.socketId}>{p.name}{p.muted ? " ・ミュート中" : " ・話し中"}</div>
                            ))}
                            {arenaVoicePeers.length === 0 && <div className="text-white/80">他の参加者はまだボイスに入っていません</div>}
                          </div>
                        </div>
                        {arenaVoiceStreams.map((s) => (<ArenaVoiceAudio key={s.socketId} stream={s.stream} />))}
                      </div>
                    )}
                  </div>
                )}
                {/* N-2306-NEW1: 待機列。 */}
                {arenaQueue.length > 0 && (
                  <div className="mt-2 text-xs text-white/80">
                    <div className="font-bold text-white/80">待機列 {arenaQueue.length}人</div>
                    <div className="mt-0.5 text-white/60">{arenaQueue.map((q) => `${q.position}番 ${q.name}`).join("、")}</div>
                  </div>
                )}
                {/* N-2306-NEW3: 連勝数 (1連勝以上だけ表示)。 */}
                {arenaStreaks.filter((s) => s.streak > 0).length > 0 && (
                  <div className="mt-2 text-xs text-white/80">
                    <div className="font-bold text-white/80">連勝</div>
                    <div className="mt-0.5 text-white/60">{arenaStreaks.filter((s) => s.streak > 0).slice(0, 3).map((s) => `${s.name} ${s.streak}連勝`).join("、")}</div>
                  </div>
                )}
                {/* N-2306-NEW3: アリーナログ (直近5件。O-NEW87: 展開時は全件)。 */}
                {arenaLog.length > 0 && (
                  <div className="mt-2 space-y-0.5 text-sm leading-relaxed text-white/85">
                    {(arenaLogExpanded ? arenaLog : arenaLog.slice(-5)).map((e, i) => (<div key={`${e.at}-${i}`}>{e.name ? `${e.name}: ` : ""}{e.text}</div>))}
                    {arenaLog.length > 5 && (
                      <button
                        type="button"
                        onClick={() => setArenaLogExpanded((v) => !v)}
                        className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95"
                      >
                        {arenaLogExpanded ? "閉じる" : "すべて表示"}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            {/* N-2306-NEW2: ホストだけがルールを変更できる (作成後でも可)。 */}
            {isArenaHost && (
              <div className="mt-3 rounded-xl bg-white/5 p-3 text-left">
                <div className="text-sm font-bold text-white">ルール変更（ホストのみ）</div>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {/* S-2911-NEW154: 対戦形式 (本家 Time)。作成フォームと同じ。
                      変更は次の試合から適用される (待機中は即反映)。 */}
                  <label className="block text-sm font-bold text-white">
                    対戦形式
                    <select value={arenaTimeBattle ? "time" : "stock"} onChange={(e) => { const v = e.target.value === "time"; if (v && arenaTimeLimit === 0) setArenaTimeLimit(150); setArenaTimeBattle(v); }} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                      <option value="stock" className="text-slate-900">ストック戦</option>
                      <option value="time" className="text-slate-900">タイム戦</option>
                    </select>
                  </label>
                  <label className="block text-sm font-bold text-white">
                    ストック
                    <select value={arenaStocks} onChange={(e) => setArenaStocks(Number(e.target.value))} disabled={arenaTimeBattle} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white disabled:opacity-40">
                      {Array.from({ length: 99 }, (_, i) => i + 1).map((n) => (<option key={n} value={n} className="text-slate-900">{n}本</option>))}
                    </select>
                  </label>
                  <label className="block text-sm font-bold text-white">
                    制限時間
                    <select value={arenaTimeLimit} onChange={(e) => setArenaTimeLimit(Number(e.target.value))} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                      {[0, 60, 90, 120, 150, 180, 240, 300, 420, 600, 720, 5940].map((n) => (<option key={n} value={n} className="text-slate-900">{n === 0 ? "時間なし" : n === 90 ? "1:30" : n === 150 ? "2:30" : n === 5940 ? "99分" : `${n / 60}分`}</option>))}
                    </select>
                  </label>
                  <label className="block text-sm font-bold text-white">
                    ステージ
                    <select value={arenaStageMode} onChange={(e) => setArenaStageMode(e.target.value as FighterStageMode)} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                      {(Object.keys(STAGE_MODE_LABEL) as FighterStageMode[]).map((v) => (<option key={v} value={v} className="text-slate-900">{STAGE_MODE_LABEL[v]}</option>))}
                    </select>
                  </label>
                  <label className="block text-sm font-bold text-white">
                    観戦上限
                    <select value={arenaMaxSpectators} onChange={(e) => setArenaMaxSpectators(Number(e.target.value))} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                      {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => (<option key={n} value={n} className="text-slate-900">{n}人</option>))}
                    </select>
                  </label>
                  <label className="block text-sm font-bold text-white">
                    ローテーション
                    <select value={arenaRotation} onChange={(e) => setArenaRotation(e.target.value as FighterArenaRotation)} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                      {ARENA_ROTATION_OPTIONS.map((v) => (<option key={v} value={v} className="text-slate-900">{ARENA_ROTATION_LABELS[v]}</option>))}
                    </select>
                  </label>
                  <label className="block text-sm font-bold text-white">
                    参加タイプ
                    <select value={arenaType} onChange={(e) => setArenaType(e.target.value as FighterArenaType)} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                      {ARENA_TYPE_OPTIONS.map((v) => (<option key={v} value={v} className="text-slate-900">{ARENA_TYPE_LABELS[v]}</option>))}
                    </select>
                    <span className="mt-0.5 block text-xs font-normal text-white/80">入場制限があるのは「初心者のみ」「エリートのみ」だけです（他は表示ラベル）。</span>
                  </label>
                  {/* N-0706-NEW6: 部屋BGM (ロビー曲) の変更。 */}
                  <label className="block text-sm font-bold text-white">
                    部屋のBGM（ロビー曲）
                    <select value={arenaBgm} onChange={(e) => setArenaBgm(e.target.value)} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                      {ARENA_BGM_OPTIONS.map((o) => (<option key={o.id} value={o.id} className="text-slate-900">{o.artist ? `${o.title} (${o.artist})` : o.title}</option>))}
                    </select>
                  </label>
                  {/* N-0706-NEW7: ボイスチャットの変更。 */}
                  <label className="block text-sm font-bold text-white">
                    ボイスチャット
                    <select value={arenaVoiceEnabled ? "on" : "off"} onChange={(e) => setArenaVoiceEnabled(e.target.value === "on")} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                      <option value="off" className="text-slate-900">オフ</option>
                      <option value="on" className="text-slate-900">オン（参加者がマイクで話せます）</option>
                    </select>
                  </label>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <label className="block text-sm font-bold text-white">
                    先に○勝
                    <select value={arenaFirstTo} onChange={(e) => setArenaFirstTo(Number(e.target.value))} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                      {[0, 2, 3, 5].map((n) => (<option key={n} value={n} className="text-slate-900">{n === 0 ? "なし" : `先に${n}勝`}</option>))}
                    </select>
                  </label>
                  <label className="block text-sm font-bold text-white">
                    アンダードッグブースト
                    <select value={arenaUnderdogBoost ? "on" : "off"} onChange={(e) => setArenaUnderdogBoost(e.target.value === "on")} className="mt-1 w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-sm text-white">
                      <option value="off" className="text-slate-900">オフ</option>
                      <option value="on" className="text-slate-900">オン</option>
                    </select>
                  </label>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-white">ダメージハンデ</span>
                  {[0, 1, 2, 3].map((i) => (
                    <label key={i} className="flex items-center gap-1 text-sm font-bold text-white">
                      P{i + 1}
                      <select value={arenaHandicaps[i] ?? 0} onChange={(e) => { const next = [...arenaHandicaps]; next[i] = Number(e.target.value); setArenaHandicaps(next); }} className="rounded-full border border-white/25 bg-white/10 px-2 py-1.5 text-sm font-bold text-white outline-none" aria-label={`P${i + 1}のダメージハンデ`}>
                        {[0, 50, 100, 150, 200, 250, 300].map((d) => (<option key={d} value={d} className="text-slate-900">{d}%</option>))}
                      </select>
                    </label>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => { void handleArenaRulesChange(); }}
                  disabled={busy || !connected}
                  className="mt-2 rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white hover:bg-white/10 disabled:opacity-50"
                >
                  ルールを変更する
                </button>
                <p className="mt-1 text-xs text-white/80">最大人数は変更できません。変えたい場合は部屋を作り直してください。</p>
              </div>
            )}
            {/* N-2306-NEW3: アリーナの定型文メッセージ。 */}
            <div className="mt-3 rounded-xl bg-white/5 p-3 text-left">
              <div className="text-sm font-bold text-white">定型文メッセージ</div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {ARENA_CANNED_MESSAGES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => { void handleSendArenaMessage(m.id); }}
                    className="rounded-full bg-white/10 px-3 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95"
                  >
                    {m.text}
                  </button>
                ))}
              </div>
            </div>
            {/* N-ARENA: ホストだけが試合を開始できる (2人以上で開始、15秒レディアップ)。 */}
            {isArenaHost && (
              <button
                type="button"
                onClick={() => { playOnlineSfx("confirm"); void handleArenaStart(); }}
                disabled={busy || !connected || (lobbyPlayers?.players.filter((p) => p).length ?? 0) < 2}
                className="game-btn-primary mt-3 w-full disabled:opacity-50"
              >
                試合開始
              </button>
            )}
          </div>
          <div>
            <div className="mb-2 text-sm font-bold text-white">DMで招待する</div>
            <input
              value={inviteQuery}
              onChange={(e) => { setInviteQuery(e.target.value); setInviteSent(null); }}
              placeholder="ユーザー名で検索"
              className="w-full rounded-xl border border-white/20 bg-white/10 px-4 py-2 text-white placeholder:text-white/70"
            />
            {inviteResults.length > 0 && (
              <div className="mt-2 overflow-hidden rounded-xl border border-white/15 bg-slate-900">
                {inviteResults.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    disabled={inviteBusy}
                    onClick={() => handleInviteDm(u)}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-white hover:bg-white/10 disabled:opacity-50"
                  >
                    <span className="font-bold">{u.displayName || u.username}</span>
                    <span className="text-white/50">@{u.username}</span>
                  </button>
                ))}
              </div>
            )}
            {inviteSent && <p className="mt-2 text-sm text-emerald-300">{inviteSent}</p>}
          </div>
          <p className="animate-pulse text-center text-sm text-white/80">相手を待っています…</p>
          <button
            type="button"
            onClick={resetToLobby}
            className="w-full rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white/80 hover:bg-white/10"
          >
            キャンセルする
          </button>
        </div>
      )}

      {/* VS画面の読み込み待ち (Team B)。試合開始前に両者のフレーム読み込みを待つ。 */}
      {phase === "vs" && vsInfo && (
        <FighterVsScreen
          players={vsInfo.players}
          stageName={vsInfo.stageName}
          progress={vsProgress}
          myReady={vsMyReady}
          oppReady={vsOppReady}
          onLeave={resetToLobby}
        />
      )}

      {(phase === "fight" || phase === "result" || phase === "replay" || phase === "input-replay") && (
        <div className="space-y-3">
          {/* N-ARENA: 観戦中の表示 + 観戦者数バッジ + 退出ボタン。観戦中は
              入力を送らない (入力ループと sendInput の両方でガード済み)。 */}
          {phase === "fight" && spectating && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-2 text-sm font-bold text-amber-200">
              {/* N-2306-NEW7: 試合中の入室は次の試合まで待たされる。 */}
              <span>{specPending ? "次の試合から観戦できます" : "観戦中"}</span>
              <span className="rounded-full bg-black/30 px-2 py-0.5 text-xs">観戦者 {specCount}人</span>
              <span className="text-xs font-normal text-amber-200/70">{specPending ? "試合中のため、次の試合開始までお待ちください" : "操作はできません（見るだけです）"}</span>
              {/* N-2306-NEW4: 観戦から対戦に参加する (待機列経由)。 */}
              <button
                type="button"
                onClick={() => { playOnlineSfx("confirm"); void handleJoinRingFromSpectate(); }}
                disabled={busy || !connected}
                className="rounded-full bg-amber-400 px-3 py-1 text-xs font-bold text-slate-900 disabled:opacity-50"
              >
                対戦に参加する
              </button>
              {myQueuePosition !== null && (
                <button
                  type="button"
                  onClick={() => { void handleLeaveArenaQueue(); }}
                  className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20"
                >
                  待機列から抜ける ({myQueuePosition}番目)
                </button>
              )}
              <button
                type="button"
                onClick={() => { playOnlineSfx("back"); handleLeaveSpectate(); }}
                className="ml-auto rounded-full bg-white px-3 py-1 text-xs font-bold text-slate-900"
              >
                観戦をやめる
              </button>
            </div>
          )}
          {/* N-ARENA: 観戦中の結果画面。リマッチ後の試合も同じ観戦ルームで
              自動的に観戦できる (再参加の操作は要らない)。 */}
          {phase === "result" && spectating && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-2 text-sm font-bold text-amber-200">
              <span>観戦中</span>
              <span className="rounded-full bg-black/30 px-2 py-0.5 text-xs">観戦者 {specCount}人</span>
              <span className="text-xs font-normal text-amber-200/70">リマッチ後の試合もこのまま観戦できます</span>
              {/* N-2306-NEW4: 観戦から対戦に参加する (待機列経由)。 */}
              <button
                type="button"
                onClick={() => { playOnlineSfx("confirm"); void handleJoinRingFromSpectate(); }}
                disabled={busy || !connected}
                className="rounded-full bg-amber-400 px-3 py-1 text-xs font-bold text-slate-900 disabled:opacity-50"
              >
                対戦に参加する
              </button>
              {myQueuePosition !== null && (
                <button
                  type="button"
                  onClick={() => { void handleLeaveArenaQueue(); }}
                  className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20"
                >
                  待機列から抜ける ({myQueuePosition}番目)
                </button>
              )}
              <button
                type="button"
                onClick={() => { playOnlineSfx("back"); handleLeaveSpectate(); }}
                className="ml-auto rounded-full bg-white px-3 py-1 text-xs font-bold text-slate-900"
              >
                観戦をやめる
              </button>
            </div>
          )}
          {/* P0-4: 相手の切断グレース中は試合一時停止中 (停止自体はサーバー側)。
              サーバーからの fighter:opponent-disconnected で表示し、
              fighter:opponent-reconnected で消える。 */}
          {phase === "fight" && opponentReconnecting && (
            <div className="rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-3 text-center text-sm font-bold text-amber-200">
              相手の再接続待ち — 試合一時停止中
            </div>
          )}
          {/* N-REPLAY-ONL: リプレイ再生のコントロール (再生・一時停止・シーク・速度・終了)。 */}
          {phase === "replay" && onlineReplay && (
            <div className="rounded-xl bg-white/5 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-white">リプレイ再生中</span>
                <span className="text-xs text-white/60">{onlineReplay.chars.map((c) => getCharacter(c.charId).name).join(" vs ")}</span>
                <button
                  type="button"
                  onClick={() => setReplayPlaying((v) => !v)}
                  className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95"
                >
                  {replayPlaying ? "一時停止" : "再生"}
                </button>
                <button
                  type="button"
                  onClick={() => setReplaySpeed((s) => (s === 1 ? 2 : s === 2 ? 0.5 : 1))}
                  className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95"
                >
                  ×{replaySpeed}
                </button>
                {/* N-REPLAY-ONL2: コマ送り (1コマ = 次/前のスナップショット。約0.1秒)。
                    送ると一時停止する。 */}
                <button
                  type="button"
                  onClick={() => stepReplayFrame(-1)}
                  className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95"
                >
                  ◀ 1コマ
                </button>
                <button
                  type="button"
                  onClick={() => stepReplayFrame(1)}
                  className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95"
                >
                  1コマ ▶
                </button>
                <button
                  type="button"
                  onClick={() => { setOnlineReplay(null); setReplayPlaying(false); setPhase("lobby"); }}
                  className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95"
                >
                  終了
                </button>
                <span className="ml-auto text-xs font-bold tabular-nums text-white/70">
                  {fmtStatTime(replayT)} / {fmtStatTime(onlineReplay.frames[onlineReplay.frames.length - 1]?.t ?? 0)}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={onlineReplay.frames[onlineReplay.frames.length - 1]?.t ?? 0}
                step={0.1}
                value={replayT}
                onChange={(e) => setReplayT(Number(e.target.value))}
                className="mt-2 w-full"
                aria-label="リプレイの再生位置"
              />
              <p className="mt-1 text-[11px] text-white/50">スナップショット記録 (約5Hz) のため、動きは少しカクつきます。</p>
            </div>
          )}
          {/* N-REPLAY-ONL2-2: 入力リプレイの再生コントロール (1F単位の入力再生。
              再生・一時停止・1Fコマ送り・シーク・速度・終了)。 */}
          {phase === "input-replay" && inputReplayUi && (
            <div className="rounded-xl bg-white/5 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-white">入力リプレイ再生中</span>
                <span className="max-w-64 truncate text-xs text-white/60">{inputReplayUi.title}</span>
                <button
                  type="button"
                  onClick={toggleInputReplayPlaying}
                  className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95"
                >
                  {inputReplayUi.playing ? "一時停止" : "再生"}
                </button>
                <button
                  type="button"
                  onClick={() => setInputReplaySpeed(inputReplayUi.speed === 1 ? 2 : inputReplayUi.speed === 2 ? 0.5 : 1)}
                  className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95"
                >
                  ×{inputReplayUi.speed}
                </button>
                <button
                  type="button"
                  onClick={() => stepInputReplay(-1)}
                  className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95"
                >
                  ◀ 1F
                </button>
                <button
                  type="button"
                  onClick={() => stepInputReplay(1)}
                  className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95"
                >
                  1F ▶
                </button>
                <button
                  type="button"
                  onClick={closeInputReplay}
                  className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95"
                >
                  終了
                </button>
                <span className="ml-auto text-xs font-bold tabular-nums text-white/70">
                  {(inputReplayUi.tick / 120).toFixed(1)}秒 / {(inputReplayUi.totalTicks / 120).toFixed(1)}秒
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={inputReplayUi.totalTicks}
                step={1}
                value={inputReplayUi.tick}
                onChange={(e) => seekInputReplayUi(Number(e.target.value))}
                className="mt-2 w-full"
                aria-label="入力リプレイの再生位置"
              />
              {/* N-2306-NEW6: リプレイ再生中のカメラ (ズーム・パン)。 */}
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-bold text-white/70">カメラ</span>
                <button type="button" onClick={() => updateReplayCam(zoomReplayCamera(replayCamRef.current, 1 / (1 + REPLAY_CAMERA_ZOOM_STEP)))} aria-label="カメラを引く" className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95">−</button>
                <span className="text-xs tabular-nums text-white/70">×{replayCam.zoom.toFixed(2)}</span>
                <button type="button" onClick={() => updateReplayCam(zoomReplayCamera(replayCamRef.current, 1 + REPLAY_CAMERA_ZOOM_STEP))} aria-label="カメラを寄せる" className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95">＋</button>
                <button type="button" onClick={() => updateReplayCam(panReplayCamera(replayCamRef.current, -REPLAY_CAMERA_PAN_STEP, 0))} aria-label="カメラを左へ" className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95">←</button>
                <button type="button" onClick={() => updateReplayCam(panReplayCamera(replayCamRef.current, REPLAY_CAMERA_PAN_STEP, 0))} aria-label="カメラを右へ" className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95">→</button>
                <button type="button" onClick={() => updateReplayCam(panReplayCamera(replayCamRef.current, 0, -REPLAY_CAMERA_PAN_STEP))} aria-label="カメラを上へ" className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95">↑</button>
                <button type="button" onClick={() => updateReplayCam(panReplayCamera(replayCamRef.current, 0, REPLAY_CAMERA_PAN_STEP))} aria-label="カメラを下へ" className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95">↓</button>
                <button type="button" onClick={() => updateReplayCam(resetReplayCamera())} className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 active:scale-95">リセット</button>
              </div>
              <p className="mt-1 text-[11px] text-white/50">入力を1F単位で再現します。CPU戦・乱闘も再生できます (たまにずれることがあります)。</p>
              {/* N-0706-NEW8: ランダム観戦の勝者予想・プレディクションポイント
                  (アリーナ観戦には予想を付けない。本家通りランダム観戦だけ)。
                  N-2506-NEW-C (0706): 2位予想も追加 (4人乱闘でのみ有効)。 */}
              {specReplayId && (
                <div className="mt-2 rounded-xl border border-amber-400/40 bg-amber-500/10 p-3">
                  <div className="text-xs font-bold text-amber-200">勝者予想・2位予想（ランダム観戦）</div>
                  {specPlayers.length >= 2 ? (
                    <>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-white/80">勝者</span>
                        {specPlayers.map((p, i) => {
                          const slot = i + 1;
                          const selected = specPredicted === slot;
                          return (
                            <button
                              key={slot}
                              type="button"
                              disabled={specPredictedSecond === slot}
                              onClick={() => { void handleSpecPredict(slot); }}
                              className={`rounded-full px-4 py-1.5 text-xs font-bold active:scale-95 disabled:opacity-40 ${selected ? "bg-amber-400 text-slate-900" : "bg-white/10 text-white hover:bg-white/20"}`}
                            >
                              {p.name}（{getCharacter(p.charId).name}）が勝つと予想
                            </button>
                          );
                        })}
                      </div>
                      {/* N-2506-NEW-C (0706): 2位予想 (4人乱闘でのみ有効。的中で
                          +100pt＋連勝加算。勝者予想と並べて、片方だけでも送れる)。 */}
                      {specPlayers.length >= 4 ? (
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <span className="text-xs font-bold text-white/80">2位</span>
                          {specPlayers.map((p, i) => {
                            const slot = i + 1;
                            const selected = specPredictedSecond === slot;
                            return (
                              <button
                                key={slot}
                                type="button"
                                disabled={specPredicted === slot}
                                onClick={() => { void handleSpecPredictSecond(slot); }}
                                className={`rounded-full px-4 py-1.5 text-xs font-bold active:scale-95 disabled:opacity-40 ${selected ? "bg-violet-400 text-slate-900" : "bg-white/10 text-white hover:bg-white/20"}`}
                              >
                                {p.name}（{getCharacter(p.charId).name}）が2位と予想
                              </button>
                            );
                          })}
                          <span className="text-xs text-white/60">2位予想は4人乱闘でのみ有効です（的中で +100pt＋連勝加算）。</span>
                        </div>
                      ) : (
                        <p className="mt-2 text-[11px] text-white/60">2位予想は4人乱闘でのみ有効です（この試合は対象外）。</p>
                      )}
                      {(specPredicted !== null || specPredictedSecond !== null) && (
                        <span className="mt-2 block text-xs text-white/70">
                          予想済み：{specPredicted !== null ? `勝者 ${specPlayers[specPredicted - 1]?.name ?? ""}` : "勝者なし"}{specPredictedSecond !== null ? ` ・ 2位 ${specPlayers[specPredictedSecond - 1]?.name ?? ""}` : ""}（再生が終わると結果が出ます。選び直しもできます）
                        </span>
                      )}
                      {specPredicted === null && specPredictedSecond === null && <span className="mt-2 block text-xs text-white/60">再生前・再生中に勝者・2位のどちらか（または両方）を選んでください。</span>}
                    </>
                  ) : (
                    <p className="mt-1 text-[11px] text-white/60">対戦者情報が取れなかったため、予想はできません。</p>
                  )}
                  {specResult && (
                    <div className="mt-2 text-sm font-bold text-white">
                      プレディクションポイント：{specResult.points ?? 0}pt
                      <span className="ml-2 text-xs font-normal text-white/70">
                        {specResult.correct ? "予想的中！" : "予想は外れました（ペナルティなし）"}
                        {typeof specResult.streak === "number" && specResult.streak > 0 ? ` ・ ${specResult.streak}連勝中` : ""}
                      </span>
                      <span className="mt-1 block text-xs font-normal text-white/70">
                        {specResult.winnerCorrect !== undefined && (specResult.winnerCorrect ? "勝者予想：的中" : "勝者予想：はずれ")}
                        {specResult.secondStatus && specResult.secondStatus !== "none" && (
                          <>
                            {" ・ "}
                            {specResult.secondStatus === "correct" ? `2位予想：的中（+${specResult.secondGained ?? 0}pt）`
                              : specResult.secondStatus === "wrong" ? "2位予想：はずれ"
                              : specResult.secondStatus === "unavailable" ? "2位予想：4人乱闘でのみ有効のため対象外（0pt）"
                              : "2位予想：照合できませんでした（古いリプレイのため）"}
                          </>
                        )}
                      </span>
                    </div>
                  )}
                </div>
              )}
              {inputReplayUi.error && <p className="mt-1 text-[11px] text-amber-300">{inputReplayUi.error}</p>}
            </div>
          )}
          {/* 上部バー: タイマー + ヘルプ (V-H15: 本家はタイマーが右上。中央チップは誤りだったため右寄せに直す)
              D-04 (2026-11-26 UI監査): flex-wrap で狭幅では2段に折り返す。 */}
          <div className="flex flex-nowrap items-center justify-end gap-2 overflow-x-auto">
            <div className="flex shrink-0 items-center gap-2 rounded-xl bg-white/10 px-4 py-1.5">
              <span className={`fg-font text-xl font-black tabular-nums ${hud?.suddenDeath ? "text-rose-400" : hud?.timeLeft != null && hud.timeLeft <= 10 ? "text-rose-400 animate-pulse" : "text-white"}`}>{phase === "input-replay" && inputReplayUi ? formatTime(inputReplayUi.tick / 120) : hud ? (hud.suddenDeath ? "SD" : hud.timeLeft == null ? "--:--.--" : formatTime(hud.timeLeft)) : "0:00.00"}</span>
              <span className="text-[11px] text-white/60">{getStageCached(stateRef.current?.stageId || stageId).name}</span>
            </div>
            {phase === "fight" && (
              <button type="button" onClick={() => toggleOnlinePause()} disabled={matchPausing === false || opponentReconnecting} title={matchPausing === false ? "この部屋ではポーズは禁止です" : opponentReconnecting ? "相手の再接続待ちです" : "ポーズ (Esc / コントローラーの＋ボタン)"} aria-label="ポーズ" className="flex h-10 shrink-0 items-center rounded-full bg-white/10 px-4 text-xs font-bold text-white/85 hover:bg-white/20 active:scale-95 disabled:opacity-40">
                {pauseInfo ? "再開" : "ポーズ"}
              </button>
            )}
            <button type="button" onClick={() => setShowHelp(true)} aria-label="操作方法" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-base font-black text-white/85 hover:bg-white/20 active:scale-95">?</button>
            {/* V-2417-NEW1: ポーズボタン (本家の + ボタン相当。Esc / コントローラーの
                Start ボタンでも同じ)。部屋のルールが OFF・相手の再接続待ちのときは使えない。 */}
            <FullscreenButton isFullscreen={isFullscreen} onToggle={toggleFullscreen} className="flex h-10 shrink-0 items-center gap-1 rounded-full bg-white/10 px-3 text-xs font-bold text-white/85 hover:bg-white/20 active:scale-95" />
            <button type="button" onClick={() => setUse3d((v) => !v)} title="3D表示 (WebGL ビルボード) / 2D表示を切り替え" className="flex h-10 shrink-0 items-center rounded-full bg-white/10 px-3 text-xs font-bold text-white/85 hover:bg-white/20 active:scale-95">
              {use3d ? "3D" : "2D"}
            </button>
            <button type="button" onClick={() => setRadarSize((v) => (v === "large" ? "small" : v === "small" ? "off" : "large"))} title="レーダーのサイズ: 大 → 小 → OFF" className="flex h-10 shrink-0 items-center rounded-full bg-white/10 px-3 text-xs font-bold text-white/85 hover:bg-white/20 active:scale-95">
              {radarSize === "large" ? "レーダー 大" : radarSize === "small" ? "レーダー 小" : "レーダー OFF"}
            </button>
            <button type="button" onClick={toggleFighterMute} aria-label={fighterMuted ? "サウンドをオンにする" : "サウンドをミュートする"} title={fighterMuted ? "サウンド ON にする" : "サウンドをミュート"} className="flex h-10 shrink-0 items-center rounded-full bg-white/10 px-3 text-xs font-bold text-white/85 hover:bg-white/20 active:scale-95">
              {fighterMuted ? "🔇 ミュート中" : "🔊 サウンド"}
            </button>
          </div>
          {/* P0-B: 回線状態 (対戦中のみ。数字は fighter:netstats から)。 */}
          {phase === "fight" && net && netQ && (
            <div className="flex justify-center">
              <span className="rounded-full bg-white/10 px-3 py-1 text-[11px] font-bold" style={{ color: netQ.color }}>
                RTT {myRtt}ms・遅延 {net.delayFrames}F・品質 {netQ.dots}
              </span>
            </div>
          )}
          {/* RT-P1-8: スナップショット途絶 (同期切れ) の表示。ソケットは生きているが
              状態が 1 秒以上来ていないときだけ出す。相手の再接続待ち (ソケット切断) の
              ときはあちらの表示が優先されるため、ここでは出さない。 */}
          {phase === "fight" && syncStalled && !opponentReconnecting && (
            <div className="rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-2 text-center text-sm font-bold text-amber-200">
              同期中… — 相手の状態が届いていません
            </div>
          )}
          {phase === "fight" && net && myRtt > 300 && (
            <div className="rounded-xl border border-red-400/40 bg-red-500/15 px-4 py-2 text-center text-sm font-bold text-red-200">
              接続が不安定です — 遅延が大きくなっています
            </div>
          )}

          <div className="relative overflow-hidden rounded-2xl border border-white/15">
            {/* 3D 表示時は WebGL キャンバスが下、2D キャンバスが上の重ね描き。2D は透明部分から 3D が透ける */}
            {/* V-2417-NEW1: ポーズ中のカメラ操作 (ローカル表示のみ)。止まった画面を
                ズーム・移動する。共有状態には一切影響しない。 */}
            <canvas ref={glCanvasRef} className="absolute inset-0 z-0 block h-full w-full" style={{ aspectRatio: "16 / 9", display: use3d ? "block" : "none", ...(pauseInfo ? { transform: `translate(${pauseCam.dx}px, ${pauseCam.dy}px) scale(${pauseCam.zoom})` } : {}), ...(pauseInfo && pauseFilter !== "none" ? { filter: pauseFilterCss[pauseFilter] } : {}) }} />
            <canvas ref={canvasRef} className="relative z-10 block h-auto w-full" style={{ aspectRatio: "16 / 9", ...(pauseInfo ? { transform: `translate(${pauseCam.dx}px, ${pauseCam.dy}px) scale(${pauseCam.zoom})` } : {}), ...(pauseInfo && pauseFilter !== "none" ? { filter: pauseFilterCss[pauseFilter] } : {}) }} />
            {/* V-2911-NEW188: ポーズカメラのフレーム (ポーズ中のみ。ローカル表示のみ)。
                「ゲームロゴ」は本家の例示 (右下の黒いゲームロゴ) の近似。 */}
            {pauseInfo && pauseFrame !== "none" && (
              <div className="pointer-events-none absolute inset-0 z-30" style={PAUSE_FRAME_STYLES[pauseFrame]} aria-hidden="true">
                {pauseFrame === "logo" && (
                  <span className="absolute bottom-2 right-3 rounded bg-black px-2 py-0.5 text-[10px] font-black tracking-widest text-white">SMASH</span>
                )}
              </div>
            )}
            {/* V-1706-18: 切断時はゲームがフリーズし、ローディングアイコンが出る
                (本家: 相手の切断時はゲームがフリーズし、数秒間ローディングアイコンが
                出て、切断したプレイヤーは CPU に置き換わる。xcord は 30 秒ポーズで
                再接続を待つため、フリーズ＋ローディング表示だけを出す。CPU 置き換えは対象外)。 */}
            {phase === "fight" && opponentReconnecting && (
              <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-black/45">
                <span className="fg-spin inline-block h-10 w-10 rounded-full border-4 border-white/25 border-t-white" />
                <span className="text-sm font-bold text-white">相手の再接続待ち…</span>
              </div>
            )}
            {/* N-BGM2-2: アリーナ式レディアップの待機表示 (コード対戦のみ。本家
                Battle Arena: 開始時に全員へ 15秒の準備時間。全員そろうか
                15秒経つと始まる。クイックプレイはすぐ始まるため出ない)。 */}
            {phase === "fight" && readyWait && (
              <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-black/55">
                <span className="text-lg font-black text-white">対戦相手の準備を待っています</span>
                <span className="text-sm font-bold tabular-nums text-white/80">残り {Math.max(0, Math.ceil((readyWait.deadline - readyWaitNow) / 1000))}秒</span>
                <div className="flex gap-2">
                  {readyWait.ready.map((r, i) => (
                    <span key={i} className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${r ? "bg-emerald-400 text-slate-900" : "bg-white/15 text-white/70"}`}>
                      {i + 1 === mySlot ? "あなた" : `P${i + 1}`} {r ? "✓" : "…"}
                    </span>
                  ))}
                </div>
                <span className="text-[11px] text-white/50">全員そろわなくても15秒で始まります</span>
                {/* N-READY-LEAVE-1: レディアップ待機中の辞退ボタン。本家 Battle Arena は
                    辞退を敗北・切断・ペナルティなしで列の最後尾へ回す。クライアントは
                    既存の退出パス (resetToLobby: fighter:leave 送信＋ロビー復帰) を
                    そのまま呼ぶだけ。サーバー側はオンライン班が別途、readyDeadline
                    残存中の退出を「辞退」として扱うよう修正中。親 div は
                    pointer-events-none のためボタンだけ pointer-events-auto にする。 */}
                <button
                  type="button"
                  onClick={() => { playOnlineSfx("back"); resetToLobby(); }}
                  className="pointer-events-auto mt-1 rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white/80 hover:bg-white/10"
                >
                  辞退する
                </button>
              </div>
            )}
            {/* ?netdbg=1: デバッグオーバーレイ (D/K/RTT/drops)。 */}
            {netdbg && phase === "fight" && (
              <div className="pointer-events-none absolute left-2 top-2 z-20 rounded-lg bg-black/70 px-2 py-1 font-mono text-[11px] leading-5 text-green-300">
                <div>D {net?.delayFrames ?? 4}F / K {net?.displayMs ?? displayDelayRef.current}ms</div>
                <div>RTT {net ? `${net.rtt[0]} / ${net.rtt[1]}` : "—"} ms</div>
                <div>drops {net ? `${net.drops[0]} / ${net.drops[1]}` : "—"}</div>
                <div>予測 {predictEnabledRef.current ? `ON ${predictStatsRef.current.ticks}F` : "OFF"} / merged {predictStatsRef.current.merged} skip {predictStatsRef.current.skipped}</div>
              </div>
            )}
            {/* タッチ操作 (キャンバス上のオーバーレイ: 左下が移動、右下がアクション。半透明でゲームが見える)
                N-ARENA: 観戦中は操作説明・タッチボタンを出さない。 */}
            {/* V-2417-NEW1: ポーズ中はタッチ操作を隠す (入力はサーバー側で捨てられるが、誤操作を防ぐ)。 */}
            {phase === "fight" && !spectating && !pauseInfo && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex origin-bottom scale-[0.68] items-end justify-between p-2 min-[480px]:scale-[0.8] sm:scale-100 [@media(pointer:fine)]:hidden" aria-label="タッチ操作">
                {/* 左: 移動 Dパッド */}
                <div className="pointer-events-auto relative h-[200px] w-[192px]">
                  <button type="button" {...holdProps("up")} aria-label="上" className="absolute left-[64px] top-0 h-16 w-16 rounded-full border border-white/40 bg-slate-900/60 text-lg font-black text-white active:bg-slate-700/60 touch-none">↑</button>
                  <button type="button" {...holdProps("left")} aria-label="左" className="absolute left-0 top-[68px] h-16 w-16 rounded-full border border-white/40 bg-slate-900/60 text-lg font-black text-white active:bg-slate-700/60 touch-none">◀</button>
                  <button type="button" {...holdProps("right")} aria-label="右" className="absolute left-[128px] top-[68px] h-16 w-16 rounded-full border border-white/40 bg-slate-900/60 text-lg font-black text-white active:bg-slate-700/60 touch-none">▶</button>
                  <button type="button" {...holdProps("down")} aria-label="下" className="absolute left-[64px] top-[136px] h-16 w-16 rounded-full border border-white/40 bg-slate-900/60 text-lg font-black text-white active:bg-slate-700/60 touch-none">↓</button>
                </div>
                {/* 右: アクションクラスター (攻撃が一番大きい) */}
                <div className="pointer-events-auto relative h-[200px] w-[304px]">
                  <button type="button" {...holdProps("shield")} aria-label="シールド" className="absolute right-0 bottom-[128px] h-[72px] w-[72px] rounded-full border border-white/40 bg-slate-400/55 text-xs font-black text-white active:bg-slate-300/70 touch-none">シールド</button>
                  <button type="button" onPointerDown={() => touchTap("special")} aria-label="必殺" className="absolute right-[128px] bottom-[112px] h-[72px] w-[72px] rounded-full border border-white/40 bg-red-500/60 text-sm font-black text-white active:bg-red-400/80 touch-none">必殺</button>
                  <button type="button" {...holdProps("jump")} aria-label="ジャンプ" className="absolute right-[128px] bottom-0 h-24 w-24 rounded-full border border-white/40 bg-sky-500/60 text-sm font-black text-white active:bg-sky-400/80 touch-none">ジャンプ</button>
                  <button type="button" {...holdProps("attack")} aria-label="攻撃" className="absolute right-0 bottom-0 h-28 w-28 rounded-full border-2 border-white/40 bg-emerald-500/65 text-xl font-black text-white active:bg-emerald-400/85 touch-none">攻撃</button>
                  <button type="button" onPointerDown={() => touchTap("grab")} aria-label="つかみ" className="absolute right-[232px] bottom-0 h-[72px] w-[72px] rounded-full border border-white/40 bg-purple-500/60 text-sm font-black text-white active:bg-purple-400/80 touch-none">つかみ</button>
                  <button type="button" onPointerDown={() => touchTap("taunt")} aria-label="アピール" className="absolute right-[240px] bottom-[80px] h-16 w-16 rounded-full border border-white/40 bg-amber-500/60 text-xs font-black text-white active:bg-amber-400/80 touch-none">アピール</button>
                </div>
              </div>
            )}

            {/* V-RTF2: 本家の試合開始は 3・2・1・GO! のみ。「READY TO FIGHT!」の
                掛け声スプラッシュは出さない (開始ボタンの文言は残す)。 */}
            {/* V-0106-3: カウントダウンはローカルと統一 (120px・上部 21%・
                均一な炎のオレンジ赤 #ff6a1a (V-0106-NEW10)。旧: 96px・上端寄せ・
                amber→orange→red)。 */}
            {/* V-2911-NEW213: サドンデス開始バナー「SUDDEN DEATH」(本家
                SmashWiki「Sudden Death」。Ultimate では全て大文字の炎の赤文字)。
                1 行で出すため狭い画面ではみ出さないよう clamp で縮小する。
                曲名・アピール定型文は試合開始のカウントダウン時のみ出す。 */}
            {phase === "fight" && (countdownNum || goFlash || sdBanner || sdGoFlash) && (
              <>
                <div className="pointer-events-none absolute inset-x-0 top-[21%] z-10 flex justify-center">
                  <span key={sdBanner ? "SD" : goFlash || sdGoFlash ? "GO" : countdownNum} className={sdBanner ? "fg-cd-pop fg-font text-[clamp(44px,8.5vw,110px)] font-black leading-none text-[#ff6a1a] drop-shadow-[0_2px_16px_rgba(0,0,0,0.9)]" : "fg-cd-pop fg-font text-[120px] font-black leading-none text-[#ff6a1a] drop-shadow-[0_2px_16px_rgba(0,0,0,0.9)]"}>{sdBanner ? "SUDDEN DEATH" : goFlash || sdGoFlash ? "GO!" : countdownNum}</span>
                </div>
                {(countdownNum || goFlash) && (
                  <>
                    {/* V-2106-2: カウントダウン中の曲名 (左上。本家「Match timer」)。 */}
                    {(() => {
                      const label = currentTrackLabel();
                      return label ? (
                        <div className="pointer-events-none absolute left-4 top-4 z-10 rounded-full bg-black/55 px-3 py-1 text-sm font-bold text-white">
                          {label}
                        </div>
                      ) : null;
                    })()}
                    {/* V-2106-11: アピールの定型文 (試合開始時。自分は左下・相手は右下)。 */}
                    <div className="pointer-events-none absolute bottom-4 left-4 z-10 text-sm font-bold text-white/90">
                      {TAUNT_MESSAGES_START[tauntMsgIdxRef.current % TAUNT_MESSAGES_START.length]}
                    </div>
                    <div className="pointer-events-none absolute bottom-4 right-4 z-10 text-sm font-bold text-white/90">
                      {TAUNT_MESSAGES_START[(tauntMsgIdxRef.current + 1) % TAUNT_MESSAGES_START.length]}
                    </div>
                  </>
                )}
              </>
            )}
            {/* V-H24: ストック数ポップアップ (1v1・ストック制でストックを失った直後に残りストック数を表示。本家は "foowish" 効果音付きだが、専用音がないため表示のみ)。 */}
            {phase === "fight" && hud?.ko && hud.ko.age < 1.2 && !hud.timeBattle && (hud.staminaHp ?? 0) === 0 && ((hud.players[hud.ko.loser - 1]?.stocks ?? 0) >= 1) && (
              <div className="pointer-events-none absolute inset-x-0 top-1/3 z-10 flex justify-center">
                <div key={hud.ko.seq} className="fg-stock-count-pop fg-font rounded-2xl bg-slate-900/80 px-5 py-2 text-center text-white ring-1 ring-white/20">
                  <div className="text-xs font-bold text-white/70">{hud.players[hud.ko.loser - 1]?.name ?? ""} の残りストック</div>
                  <div className="text-3xl font-black text-amber-300">{hud.players[hud.ko.loser - 1]?.stocks ?? 0}</div>
                </div>
              </div>
            )}
          </div>


            {/* V-2417-NEW1: オンラインポーズメニュー (本家 Ultimate のポーズメニュー構成:
                再開 / カメラ操作 / 技表 / コントローラー接続 / 試合をやめる。フレーム送りは
                ローカル閲覧のみのためオンラインでは出さない)。
                ポーズ中はサーバーがシミュレーションを止めているため画面は凍結している
                (タイマーも進まない)。カメラ・技表はローカルUIのみで共有状態に影響しない。
                再開と「試合をやめる」だけが共有状態を変える。「試合をやめる」は切断・放棄と
                同じ結果処理 (相手の勝ち) になる。 */}
          {/* D-01 (2026-11-26 UI監査): ポーズメニューを16:9キャンバス枠の外の通常フローに出す (モーダル化)。
              旧: キャンバスコンテナ内の absolute inset-0 (overflow-hidden の枠内で切れていた)。 */}
          {phase === "fight" && pauseInfo && (
            <div className="relative z-20 mt-3 rounded-2xl bg-slate-900/95 p-4 ring-1 ring-white/15 flex flex-col items-center justify-center gap-3">
              <span className="text-xl font-black tracking-widest text-white">PAUSE</span>
              <span className="text-center text-sm font-bold text-white/85">
                {pauseInfo.by === mySlot ? "あなたがポーズしました" : `${opponentName || "相手"}がポーズしました`}・タイマーは止まっています
                {pauseRemainSec != null && `（自動再開まで あと${pauseRemainSec}秒）`}
              </span>
              {pauseMenuTab === "main" ? (
                <div className="flex w-64 flex-col items-center gap-2">
                  <button type="button" onClick={() => requestOnlineResume()} className="game-btn-primary w-full px-5 py-2.5 rounded-xl font-bold text-sm">
                    再開
                  </button>
                  {/* V-2911-NEW204: 切りふだ発動中はカメラ操作だけ不可 (ポーズ自体は可能)。 */}
                  <button type="button" disabled={pauseCamBlocked} onClick={() => setPauseMenuTab("camera")} className="game-btn-ghost w-full px-5 py-2.5 rounded-xl font-bold text-sm disabled:opacity-40">
                    カメラ操作
                  </button>
                  <button type="button" onClick={() => { setShowMoves(true); setShowHelp(true); }} className="game-btn-ghost w-full px-5 py-2.5 rounded-xl font-bold text-sm">
                    技表を見る
                  </button>
                  <button type="button" onClick={() => setShowHelp(true)} className="game-btn-ghost w-full px-5 py-2.5 rounded-xl font-bold text-sm">
                    コントローラー接続{padName ? `：${padName}` : "（未接続）"}
                  </button>
                  {/* G-LOWPOWER (2026-12-08 Team G): 軽量モード (ローカルと共通設定。対戦中でも切替可)。 */}
                  <button type="button" aria-pressed={lowPower} onClick={() => { const v = !lowPower; setLowPower(v); saveFighterLowPower(v); }} className="game-btn-ghost w-full px-5 py-2.5 rounded-xl font-bold text-sm">
                    軽量モード：{lowPower ? "オン" : "オフ"}（重いとき解像度を下げて軽くします）
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (pauseQuitArmed) resetToLobby();
                      else setPauseQuitArmed(true);
                    }}
                    className="w-full rounded-xl border border-red-400/50 bg-red-500/20 px-4 py-2 font-bold text-sm text-red-200 hover:bg-red-500/30"
                  >
                    {pauseQuitArmed ? "本当にやめますか？（もう一度押すと放棄）" : "試合をやめる"}
                  </button>
                  {pauseInfo.pausesLeft != null && (
                    <span className="text-sm text-white/90">残りポーズ回数：{pauseInfo.pausesLeft}回</span>
                  )}
                </div>
              ) : (
                <div className="flex w-64 flex-col items-center gap-2">
                  <div className="text-base font-black text-white">カメラ操作</div>
                  <div className="text-center text-sm font-bold text-white/85">止まった画面をズーム・移動できます（自分だけの表示）</div>
                  {/* V-2911-NEW204: 切りふだ発動中はカメラ操作だけ不可 (ポーズ自体は可能)。 */}
                  {pauseCamBlocked && (
                    <div className="text-center text-sm font-bold text-amber-300">切りふだ発動中はカメラ操作できません</div>
                  )}
                  <div className="flex gap-2">
                    <button type="button" disabled={pauseCamBlocked} onClick={() => setPauseCam((c) => ({ ...c, zoom: Math.min(2, Math.round((c.zoom + 0.25) * 100) / 100) }))} className="game-btn-ghost px-5 py-2.5 rounded-xl font-bold text-sm disabled:opacity-40">＋ ズーム</button>
                    <button type="button" disabled={pauseCamBlocked} onClick={() => setPauseCam((c) => ({ ...c, zoom: Math.max(1, Math.round((c.zoom - 0.25) * 100) / 100) }))} className="game-btn-ghost px-5 py-2.5 rounded-xl font-bold text-sm disabled:opacity-40">－ ズーム</button>
                  </div>
                  <div className="flex gap-2">
                    <button type="button" disabled={pauseCamBlocked} aria-label="上へ" onClick={() => setPauseCam((c) => ({ ...c, dy: c.dy - 40 }))} className="game-btn-ghost px-5 py-2.5 rounded-xl font-bold text-sm disabled:opacity-40">↑</button>
                    <button type="button" disabled={pauseCamBlocked} aria-label="左へ" onClick={() => setPauseCam((c) => ({ ...c, dx: c.dx - 40 }))} className="game-btn-ghost px-5 py-2.5 rounded-xl font-bold text-sm disabled:opacity-40">←</button>
                    <button type="button" disabled={pauseCamBlocked} aria-label="下へ" onClick={() => setPauseCam((c) => ({ ...c, dy: c.dy + 40 }))} className="game-btn-ghost px-5 py-2.5 rounded-xl font-bold text-sm disabled:opacity-40">↓</button>
                    <button type="button" disabled={pauseCamBlocked} aria-label="右へ" onClick={() => setPauseCam((c) => ({ ...c, dx: c.dx + 40 }))} className="game-btn-ghost px-5 py-2.5 rounded-xl font-bold text-sm disabled:opacity-40">→</button>
                  </div>
                  <button type="button" disabled={pauseCamBlocked} onClick={() => setPauseCam({ zoom: 1, dx: 0, dy: 0 })} className="game-btn-ghost w-full px-5 py-2.5 rounded-xl font-bold text-sm disabled:opacity-40">リセット</button>
                  {/* V-2911-NEW187: フィルター (ローカル表示のみ。サーバーへは送信しない)。 */}
                  <div className="text-base font-black text-white">フィルター</div>
                  <div className="flex flex-wrap justify-center gap-1">
                    {PAUSE_FILTER_IDS.map((f) => (
                      <button key={f} type="button" disabled={pauseCamBlocked} aria-pressed={pauseFilter === f} onClick={() => setPauseFilter(f)} className={`rounded-full px-2 py-1 text-xs font-bold disabled:opacity-40 ${pauseFilter === f ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 hover:bg-white/20"}`}>
                        {PAUSE_FILTER_LABELS[f]}
                      </button>
                    ))}
                  </div>
                  {/* V-2911-NEW188: フレーム (ローカル表示のみ。サーバーへは送信しない)。 */}
                  <div className="text-base font-black text-white">フレーム</div>
                  <div className="flex flex-wrap justify-center gap-1">
                    {PAUSE_FRAME_IDS.map((f) => (
                      <button key={f} type="button" disabled={pauseCamBlocked} aria-pressed={pauseFrame === f} onClick={() => setPauseFrame(f)} className={`rounded-full px-2 py-1 text-xs font-bold disabled:opacity-40 ${pauseFrame === f ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 hover:bg-white/20"}`}>
                        {PAUSE_FRAME_LABELS[f]}
                      </button>
                    ))}
                  </div>
                  <button type="button" onClick={() => setPauseMenuTab("main")} className="game-btn-primary w-full px-5 py-2.5 rounded-xl font-bold text-sm">戻る</button>
                </div>
              )}
            </div>
          )}



          {/* HUD (本家通り画面下部: %・ストックは画面の下。操作方法の凡例はヘルプモーダルへ移した) */}
          <div className="flex items-stretch gap-2">
            <div ref={chip1Ref} className="relative flex-1 overflow-hidden rounded-xl bg-white/10 px-3 py-2 transition-opacity duration-200" style={{ borderTop: `3px solid ${COLORS[0]}`, opacity: hud?.p1.nearHud ? 0.45 : 1 }}>
              {/* V-H19: シリーズシンボルの透かし (本家のメーターはシリーズシンボルの上に重なる)。 */}
              <span className="pointer-events-none absolute -right-1 -top-4 select-none text-[64px] font-black leading-none text-white/[0.08]">{hud?.p1.charId ? SERIES_MARK[CHAR_SERIES[hud.p1.charId]] ?? "" : ""}</span>
              {/* V-1706-4: 120% 以上のときメーター自体から煙が出る (％が高いほど激しく)。 */}
              {!dmg1.stamina && dmg1.value >= 120 && [0, 1, 2, 3, 4].slice(0, dmg1.value >= 200 ? 5 : 3).map((k) => (
                <span
                  key={k}
                  className="fg-meter-smoke"
                  style={{
                    left: `${18 + k * 16}%`,
                    bottom: 6,
                    width: 16 + (k % 2) * 6,
                    height: 16 + (k % 2) * 6,
                    animationDuration: `${Math.max(0.7, 1.5 - dmg1.value / 300)}s`,
                    animationDelay: `${k * 0.22}s`,
                  }}
                />
              ))}
              <div className="flex items-center justify-between gap-2">
                <div className={`truncate text-xs font-bold${hud?.p1.rage ? " fg-rage-blink" : ""}`} style={{ color: COLORS[0] }}>
                  {hud?.p1.name || "プレイヤー1"}{mySlot === 1 ? " (あなた)" : ""}
                  {hud?.teamMode && (hud.p1.team ?? -1) >= 0 && (
                    <span className={`ml-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${teamBadge(hud.p1.team).bg} ${teamBadge(hud.p1.team).text}`}>{teamBadge(hud.p1.team).label}</span>
                  )}
                </div>
                {hud?.timeBattle ? (
                  // S-2911-NEW154: タイム戦はストックの代わりにポイント (KO数 − 自滅数) を出す (ローカルと同じ)。
                  <span className="fg-font text-sm font-black text-white">ポイント {(hud.p1.points ?? 0) > 0 ? `+${hud.p1.points}` : `${hud.p1.points ?? 0}`}</span>
                ) : (
                <span className="flex items-center gap-0.5">
                  {(hud?.p1.stocks ?? 0) > 5 ? (
                    // V-H17: ストック6個以上は本家通りアイコン1個＋「×N」。
                    <span className="flex items-center gap-1">
                      {hud?.p1.charId && CHARACTER_LIST.some((c) => c.id === hud.p1.charId) ? (
                        <FighterRenderThumb charId={hud.p1.charId} size={26} />
                      ) : (
                        <span style={{ color: COLORS[0] }}>●</span>
                      )}
                      <span className="fg-font text-sm font-black text-white">×{hud?.p1.stocks ?? 0}</span>
                    </span>
                  ) : (
                    Array.from({ length: Math.max(0, maxStocksRef.current) }, (_, k) => {
                      // ストック消失アニメ (V-KO4): 今落ちたばかりのアイコン (k === 残ストック)
                      // だけが弾けて消える (0.6 秒)。KO イベントの seq でキーを変えて再発火する。
                      const justLost = !!hud?.ko && hud.ko.age < 1.2 && hud.ko.loser === 1 && k === (hud?.p1.stocks ?? 0);
                      return (
                        <span
                          key={justLost ? `lost-${hud?.ko?.seq ?? 0}` : k}
                          className={justLost ? "fg-stock-pop" : k < (hud?.p1.stocks ?? 0) ? "" : "opacity-25 grayscale"}
                        >
                          {hud?.p1.charId && CHARACTER_LIST.some((c) => c.id === hud.p1.charId) ? (
                            <FighterRenderThumb charId={hud.p1.charId} size={26} />
                          ) : (
                            <span style={{ color: COLORS[0] }}>●</span>
                          )}
                        </span>
                      );
                    })
                  )}
                </span>
                )}
              </div>
              <div className="flex items-end gap-2">
                {/* V-H19: ％の横に斜めポートレート (本家は angled portrait)。 */}
                {hud?.p1.charId && CHARACTER_LIST.some((c) => c.id === hud.p1.charId) ? (
                  <span className="relative mb-0.5 shrink-0 max-[479px]:scale-[0.8] max-[479px]:origin-bottom-left">
                    <span className={`relative block overflow-hidden rounded-lg${hud?.p1.eyeGlow ? " fg-eye-glow" : ""}`} style={{ transform: "skewX(-8deg)" }}>
                      <FighterRenderThumb charId={hud.p1.charId} size={40} face />
                      {hud?.p1.parryGlint ? (
                        // V-2911-NEW218: パリィ成功時のポートレートの目輝き (本家: 試合前スプラッシュの
                        // 目の輝きが一瞬表示される。Perfect shield 頁 L241-242)。色・継続時間は未確認のため
                        // 現行の黄色系 (白〜淡黄の星形グリント) で描く。
                        <span className="pointer-events-none absolute inset-0 z-10" aria-hidden="true">
                          <svg className="absolute inset-0 h-full w-full" viewBox="0 0 44 44" fill="none" style={{ filter: "drop-shadow(0 0 3px rgba(255,214,10,0.95))" }} aria-hidden="true">
                            <path d="M15 9l1.6 4.4L21 15l-4.4 1.6L15 21l-1.6-4.4L9 15l4.4-1.6z" fill="#ffffff" />
                            <path d="M29 9l1.6 4.4L35 15l-4.4 1.6L29 21l-1.6-4.4L23 15l4.4-1.6z" fill="#fff7ae" />
                          </svg>
                        </span>
                      ) : null}
                    </span>
                    {/* V-2911-NEW216: 120% 超でダメージメーターの肖像から煙が出る (本家: SSBU頁 L1050)。
                        頭上の湯気とは別に肖像から出す。120% 境界は未確認 (SSBU頁は more than 120%、
                        Damage meter頁抜粋は 120% or above) のためしきい値は damage > 120。 */}
                    {!dmg1.stamina && dmg1.value > 120 && [0, 1, 2].map((k) => (
                      <span
                        key={k}
                        className="fg-meter-smoke"
                        style={{
                          left: `${12 + k * 26}%`,
                          bottom: 30,
                          width: 13 + (k % 2) * 5,
                          height: 13 + (k % 2) * 5,
                          animationDuration: `${Math.max(0.7, 1.5 - dmg1.value / 300)}s`,
                          animationDelay: `${k * 0.25}s`,
                        }}
                      />
                    ))}
                  </span>
                ) : null}
                <span className="fg-font text-3xl font-black tabular-nums whitespace-nowrap fg-dmg-outline" style={{ color: dmg1.color }}>
                  <span key={`${dmg1.stamina ? "hp" : "pct"}${dmg1.value}-${hud?.ko?.seq ?? 0}`} className={`fg-dmg-pop${hud?.ko && hud.ko.age < 1.2 && hud.ko.loser === 1 ? " fg-ko-burst" : hud?.ko && hud.ko.age < 1.2 ? " fg-winner-flame" : ""}`}>
                    {/* V-1706-3: KOされた側の数字はバラバラに砕けて散る。 */}
                    {/* V-1706-5: 被弾時のメーターの揺れ (本家: 被弾時にメーターが左右に揺れる。999% では揺れない)。 */}
                    <span className={!dmg1.stamina && dmg1.value >= 999 ? "" : "fg-meter-shake"}>
                    {hud?.ko && hud.ko.age < 1.2 && hud.ko.loser === 1 && !dmg1.stamina
                      ? dmg1.value.toFixed(1).split("").map((ch, di) => (
                        <span key={di} className={`fg-shatter-digit fg-shatter-${di % 6}`}>{ch}</span>
                      ))
                      : dmg1.stamina ? `HP ${dmg1.value}` : <DamageDigits value={dmg1.value} everDamaged={dmg1.everDamaged} />}
                    </span>
                  </span>{dmg1.stamina ? "" : "%"}
                </span>
              </div>
              {/* N-QP-FSITEM: FSメーター (本家: 必殺ワザゲージ。たまると最後の切りふだ)。
                      N-0906-I: 満タン時は本家の青い発光＋電撃の放射 (青白いバー＋青い稲妻＋青いグロー)。 */}
              {hud?.fsMeterOn && (
                <div className="mt-1 flex items-center gap-1">
                  <span className="relative h-2 flex-1 overflow-hidden rounded-full bg-black/30" style={{ boxShadow: hud.p1.fsMeter >= 100 ? "0 0 10px rgba(59,130,246,0.85), 0 0 18px rgba(96,165,250,0.5)" : undefined }}>
                    <span className={`block h-full rounded-full transition-all ${hud.p1.fsMeter >= 100 ? "bg-sky-300" : "bg-sky-400"}`} style={{ width: `${Math.min(100, Math.round(hud.p1.fsMeter))}%` }} />
                    {/* V-2201-NEW2: 満タン＝待機中は電気でビリビリする (本家 SmashWiki「Damage meter」)。 */}
                    {hud.p1.fsMeter >= 100 && (
                      <span className="pointer-events-none absolute inset-0 flex items-center justify-around">
                        {[0, 1, 2].map((k) => (
                          <svg key={k} className="fg-fs-crackle h-3 w-2" style={{ animationDelay: `${k * 0.06}s` }} viewBox="0 0 24 24" fill="#dbeafe" aria-hidden="true"><path d="M13 2 5 14h5l-1 8 9-13h-5l1-7z" /></svg>
                        ))}
                      </span>
                    )}
                  </span>
                  {/* V-2911-NEW184: 本家の FSメーターは色付きバーのみのため「FS」ラベル・
                      数値％・「切りふだ！」バッジは出さない (バー＋満タン時の青い輝きのみ)。 */}
                </div>
              )}
              {/* V-1706-3: KOを取った側のメーターは炎に包まれる。 */}
              {hud?.ko && hud.ko.age < 1.2 && hud.ko.loser !== 1 && (
                <span className="pointer-events-none absolute inset-x-2 bottom-0 z-10 flex items-end justify-center gap-1">
                  {[0, 1, 2, 3, 4].map((k) => (
                    <span key={k} className="fg-flame-tongue" style={{ animationDelay: `${k * 0.07}s`, height: 26 + (k % 3) * 8 }} />
                  ))}
                </span>
              )}
              {hud?.p1.steve ? <SteveHudRow data={hud.p1.steve} /> : null}
              {hud?.p1.wing ? <WingHudRow data={hud.p1.wing} /> : null}
              {hud?.p1.rob ? <RobHudRow data={hud.p1.rob} /> : null}
              {hud?.p1.mac ? <MacHudRow data={hud.p1.mac} /> : null}
              {hud?.p1.joker ? <JokerHudRow data={hud.p1.joker} /> : null}
            </div>
            <div ref={chip2Ref} className="relative flex-1 overflow-hidden rounded-xl bg-white/10 px-3 py-2 text-right transition-opacity duration-200" style={{ borderTop: `3px solid ${COLORS[1]}`, opacity: hud?.p2.nearHud ? 0.45 : 1 }}>
              {/* V-H19: シリーズシンボルの透かし (本家のメーターはシリーズシンボルの上に重なる)。 */}
              <span className="pointer-events-none absolute -left-1 -top-4 select-none text-[64px] font-black leading-none text-white/[0.08]">{hud?.p2.charId ? SERIES_MARK[CHAR_SERIES[hud.p2.charId]] ?? "" : ""}</span>
              {/* V-1706-4: 120% 以上のときメーター自体から煙が出る (％が高いほど激しく)。 */}
              {!dmg2.stamina && dmg2.value >= 120 && [0, 1, 2, 3, 4].slice(0, dmg2.value >= 200 ? 5 : 3).map((k) => (
                <span
                  key={k}
                  className="fg-meter-smoke"
                  style={{
                    left: `${18 + k * 16}%`,
                    bottom: 6,
                    width: 16 + (k % 2) * 6,
                    height: 16 + (k % 2) * 6,
                    animationDuration: `${Math.max(0.7, 1.5 - dmg2.value / 300)}s`,
                    animationDelay: `${k * 0.22}s`,
                  }}
                />
              ))}
              <div className="flex items-center justify-between gap-2">
                {hud?.timeBattle ? (
                  // S-2911-NEW154: タイム戦はストックの代わりにポイント (KO数 − 自滅数) を出す (ローカルと同じ)。
                  <span className="fg-font text-sm font-black text-white">ポイント {(hud.p2.points ?? 0) > 0 ? `+${hud.p2.points}` : `${hud.p2.points ?? 0}`}</span>
                ) : (
                <span className="flex items-center gap-0.5">
                  {(hud?.p2.stocks ?? 0) > 5 ? (
                    // V-H17: ストック6個以上は本家通りアイコン1個＋「×N」。
                    <span className="flex items-center gap-1">
                      {hud?.p2.charId && CHARACTER_LIST.some((c) => c.id === hud.p2.charId) ? (
                        <FighterRenderThumb charId={hud.p2.charId} size={26} />
                      ) : (
                        <span style={{ color: COLORS[1] }}>●</span>
                      )}
                      <span className="fg-font text-sm font-black text-white">×{hud?.p2.stocks ?? 0}</span>
                    </span>
                  ) : (
                    Array.from({ length: Math.max(0, maxStocksRef.current) }, (_, k) => {
                      // ストック消失アニメ (V-KO4): 今落ちたばかりのアイコン (k === 残ストック)
                      // だけが弾けて消える (0.6 秒)。KO イベントの seq でキーを変えて再発火する。
                      const justLost = !!hud?.ko && hud.ko.age < 1.2 && hud.ko.loser === 2 && k === (hud?.p2.stocks ?? 0);
                      return (
                        <span
                          key={justLost ? `lost-${hud?.ko?.seq ?? 0}` : k}
                          className={justLost ? "fg-stock-pop" : k < (hud?.p2.stocks ?? 0) ? "" : "opacity-25 grayscale"}
                        >
                          {hud?.p2.charId && CHARACTER_LIST.some((c) => c.id === hud.p2.charId) ? (
                            <FighterRenderThumb charId={hud.p2.charId} size={26} />
                          ) : (
                            <span style={{ color: COLORS[1] }}>●</span>
                          )}
                        </span>
                      );
                    })
                  )}
                </span>
                )}
                <div className={`truncate text-xs font-bold${hud?.p2.rage ? " fg-rage-blink" : ""}`} style={{ color: COLORS[1] }}>
                  {hud?.p2.name || "プレイヤー2"}{mySlot === 2 ? " (あなた)" : ""}
                  {hud?.teamMode && (hud.p2.team ?? -1) >= 0 && (
                    <span className={`ml-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${teamBadge(hud.p2.team).bg} ${teamBadge(hud.p2.team).text}`}>{teamBadge(hud.p2.team).label}</span>
                  )}
                </div>
              </div>
              <div className="flex items-end justify-end gap-2">
                <span className="fg-font text-3xl font-black tabular-nums whitespace-nowrap fg-dmg-outline" style={{ color: dmg2.color }}>
                  <span key={`${dmg2.stamina ? "hp" : "pct"}${dmg2.value}-${hud?.ko?.seq ?? 0}`} className={`fg-dmg-pop${hud?.ko && hud.ko.age < 1.2 && hud.ko.loser === 2 ? " fg-ko-burst" : hud?.ko && hud.ko.age < 1.2 ? " fg-winner-flame" : ""}`}>
                    {/* V-1706-3: KOされた側の数字はバラバラに砕けて散る。 */}
                    {/* V-1706-5: 被弾時のメーターの揺れ (本家: 被弾時にメーターが左右に揺れる。999% では揺れない)。 */}
                    <span className={!dmg2.stamina && dmg2.value >= 999 ? "" : "fg-meter-shake"}>
                    {hud?.ko && hud.ko.age < 1.2 && hud.ko.loser === 2 && !dmg2.stamina
                      ? dmg2.value.toFixed(1).split("").map((ch, di) => (
                        <span key={di} className={`fg-shatter-digit fg-shatter-${di % 6}`}>{ch}</span>
                      ))
                      : dmg2.stamina ? `HP ${dmg2.value}` : <DamageDigits value={dmg2.value} everDamaged={dmg2.everDamaged} />}
                    </span>
                  </span>{dmg2.stamina ? "" : "%"}
                </span>
                {/* V-H19: ％の横に斜めポートレート (本家は angled portrait。P2 は右側)。 */}
                {hud?.p2.charId && CHARACTER_LIST.some((c) => c.id === hud.p2.charId) ? (
                  <span className="relative mb-0.5 shrink-0 max-[479px]:scale-[0.8] max-[479px]:origin-bottom-right">
                    <span className={`relative block overflow-hidden rounded-lg${hud?.p2.eyeGlow ? " fg-eye-glow" : ""}`} style={{ transform: "skewX(8deg)" }}>
                      <FighterRenderThumb charId={hud.p2.charId} size={40} face />
                      {hud?.p2.parryGlint ? (
                        // V-2911-NEW218: パリィ成功時のポートレートの目輝き (P1 と同じ。Perfect shield 頁 L241-242)。
                        <span className="pointer-events-none absolute inset-0 z-10" aria-hidden="true">
                          <svg className="absolute inset-0 h-full w-full" viewBox="0 0 44 44" fill="none" style={{ filter: "drop-shadow(0 0 3px rgba(255,214,10,0.95))" }} aria-hidden="true">
                            <path d="M15 9l1.6 4.4L21 15l-4.4 1.6L15 21l-1.6-4.4L9 15l4.4-1.6z" fill="#ffffff" />
                            <path d="M29 9l1.6 4.4L35 15l-4.4 1.6L29 21l-1.6-4.4L23 15l4.4-1.6z" fill="#fff7ae" />
                          </svg>
                        </span>
                      ) : null}
                    </span>
                    {/* V-2911-NEW216: 120% 超でダメージメーターの肖像から煙が出る (P1 と同じ。SSBU頁 L1050)。
                        120% 境界は未確認 (SSBU頁は more than 120%、Damage meter頁抜粋は 120% or above)
                        のためしきい値は damage > 120。P2 肖像は外側ラッパーがなかったため P1 と同じ
                        構造に揃えた (煙が overflow-hidden で切れないようにする)。 */}
                    {!dmg2.stamina && dmg2.value > 120 && [0, 1, 2].map((k) => (
                      <span
                        key={k}
                        className="fg-meter-smoke"
                        style={{
                          left: `${12 + k * 26}%`,
                          bottom: 30,
                          width: 13 + (k % 2) * 5,
                          height: 13 + (k % 2) * 5,
                          animationDuration: `${Math.max(0.7, 1.5 - dmg2.value / 300)}s`,
                          animationDelay: `${k * 0.25}s`,
                        }}
                      />
                    ))}
                  </span>
                ) : null}
              </div>
              {/* N-QP-FSITEM: FSメーター (本家: 必殺ワザゲージ。たまると最後の切りふだ)。
                      N-0906-I: 満タン時は本家の青い発光＋電撃の放射 (青白いバー＋青い稲妻＋青いグロー)。 */}
              {hud?.fsMeterOn && (
                <div className="mt-1 flex items-center gap-1">
                  <span className="relative h-2 flex-1 overflow-hidden rounded-full bg-black/30" style={{ boxShadow: hud.p2.fsMeter >= 100 ? "0 0 10px rgba(59,130,246,0.85), 0 0 18px rgba(96,165,250,0.5)" : undefined }}>
                    <span className={`block h-full rounded-full transition-all ${hud.p2.fsMeter >= 100 ? "bg-sky-300" : "bg-sky-400"}`} style={{ width: `${Math.min(100, Math.round(hud.p2.fsMeter))}%` }} />
                    {/* V-2201-NEW2: 満タン＝待機中は電気でビリビリする (本家 SmashWiki「Damage meter」)。 */}
                    {hud.p2.fsMeter >= 100 && (
                      <span className="pointer-events-none absolute inset-0 flex items-center justify-around">
                        {[0, 1, 2].map((k) => (
                          <svg key={k} className="fg-fs-crackle h-3 w-2" style={{ animationDelay: `${k * 0.06}s` }} viewBox="0 0 24 24" fill="#dbeafe" aria-hidden="true"><path d="M13 2 5 14h5l-1 8 9-13h-5l1-7z" /></svg>
                        ))}
                      </span>
                    )}
                  </span>
                  {/* V-2911-NEW184: 本家の FSメーターは色付きバーのみのため「FS」ラベル・
                      数値％・「切りふだ！」バッジは出さない (バー＋満タン時の青い輝きのみ)。 */}
                </div>
              )}
              {/* V-1706-3: KOを取った側のメーターは炎に包まれる。 */}
              {hud?.ko && hud.ko.age < 1.2 && hud.ko.loser !== 2 && (
                <span className="pointer-events-none absolute inset-x-2 bottom-0 z-10 flex items-end justify-center gap-1">
                  {[0, 1, 2, 3, 4].map((k) => (
                    <span key={k} className="fg-flame-tongue" style={{ animationDelay: `${k * 0.07}s`, height: 26 + (k % 3) * 8 }} />
                  ))}
                </span>
              )}
              {hud?.p2.steve ? <SteveHudRow data={hud.p2.steve} align="right" /> : null}
              {hud?.p2.wing ? <WingHudRow data={hud.p2.wing} align="right" /> : null}
              {hud?.p2.rob ? <RobHudRow data={hud.p2.rob} align="right" /> : null}
              {hud?.p2.mac ? <MacHudRow data={hud.p2.mac} align="right" /> : null}
              {hud?.p2.joker ? <JokerHudRow data={hud.p2.joker} align="right" /> : null}
            </div>
          </div>

          {/* N-FFA-UI: 3〜4人乱闘の P3/P4 チップ (本家は 4 人分を並べる。2 人のときは出ない)。 */}
          {hud && hud.players.length > 2 && (
            <div className="mt-2 flex items-stretch gap-2">
              {hud.players.slice(2).map((pp, k) => {
                const slot = k + 3;
                const d = slot === 3 ? dmg3 : dmg4;
                // V-2417-NEW5: P3/P4 チップも P1/P2 と同じく、誰かがメーターの
                // 側 (左/右) の画面下端帯に回ると半透明になる (pp.nearHud)。
                return (
                  <div key={slot} className="relative flex-1 overflow-hidden rounded-xl bg-white/10 px-3 py-2 transition-opacity duration-200" style={{ borderTop: `3px solid ${COLORS[slot - 1]}`, opacity: pp.nearHud ? 0.45 : 1 }}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="truncate text-xs font-bold" style={{ color: COLORS[slot - 1] }}>
                        {pp.name || `プレイヤー${slot}`}{mySlot === slot ? " (あなた)" : ""}
                        {hud.teamMode && pp.team >= 0 && (
                          <span className={`ml-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold text-white ${teamBadge(pp.team).bg}`}>{teamBadge(pp.team).label}</span>
                        )}
                      </div>
                      <span className="flex items-center gap-0.5">
                        {pp.charId && CHARACTER_LIST.some((c) => c.id === pp.charId) ? (
                          <FighterRenderThumb charId={pp.charId} size={26} />
                        ) : (
                          <span style={{ color: COLORS[slot - 1] }}>●</span>
                        )}
                        <span className="fg-font text-sm font-black text-white">×{pp.stocks}</span>
                      </span>
                    </div>
                    <div className="flex items-end gap-2">
                      <span className="fg-font text-3xl font-black tabular-nums whitespace-nowrap fg-dmg-outline" style={{ color: d.color }}>
                        {d.stamina ? `HP ${d.value}` : (<><DamageDigits value={d.value} everDamaged={d.everDamaged} />%</>)}
                      </span>
                    </div>
                    {hud.fsMeterOn && (
                      <div className="mt-1 flex items-center gap-1">
                              <span className="relative h-2 flex-1 overflow-hidden rounded-full bg-black/30" style={{ boxShadow: pp.fsMeter >= 100 ? "0 0 10px rgba(59,130,246,0.85), 0 0 18px rgba(96,165,250,0.5)" : undefined }}>
                          <span className={`block h-full rounded-full transition-all ${pp.fsMeter >= 100 ? "bg-sky-300" : "bg-sky-400"}`} style={{ width: `${Math.min(100, Math.round(pp.fsMeter))}%` }} />
                          {/* V-2201-NEW2: 満タン＝待機中は電気でビリビリする (本家 SmashWiki「Damage meter」)。 */}
                          {pp.fsMeter >= 100 && (
                            <span className="pointer-events-none absolute inset-0 flex items-center justify-around">
                              {[0, 1, 2].map((k) => (
                                <svg key={k} className="fg-fs-crackle h-3 w-2" style={{ animationDelay: `${k * 0.06}s` }} viewBox="0 0 24 24" fill="#dbeafe" aria-hidden="true"><path d="M13 2 5 14h5l-1 8 9-13h-5l1-7z" /></svg>
                              ))}
                            </span>
                          )}
                        </span>
                        {/* V-2911-NEW184: 本家の FSメーターは色付きバーのみのため「FS」ラベル・
                            数値％・「切りふだ！」バッジは出さない (バー＋満タン時の青い輝きのみ)。 */}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {phase === "fight" && (
            <>
              {/* N-TEAM-SHARE: シェアストック (チームストック戦で、最終ストックを失った
                  味方がストック 2 以上の味方から 1 つ借りて復活)。自分のストックが 0 で、
                  同じチームにストック 2 以上の味方がいるときだけ出る。サーバー側の
                  fighter:share-stock が未対応の場合は失敗の旨を出す。 */}
              {hud?.teamMode && mySlot != null && (hud.players[mySlot - 1]?.stocks ?? 0) === 0 && hud.players.some((p, i) => i !== mySlot - 1 && p.team === (hud.players[mySlot - 1]?.team ?? -1) && p.stocks >= 2) && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await requestShareStock();
                    if (res.ok) showOnlineToast("ストックを分けてもらいました！");
                    else showOnlineToast(res.error === "timeout" ? "シェアストックはサーバー対応後に使えます" : "ストックを分けてもらえませんでした");
                  }}
                  className="w-full rounded-xl bg-amber-400 px-4 py-2 text-sm font-black text-slate-900 hover:brightness-110 active:scale-[0.99]"
                >
                  ストックを分けてもらう
                </button>
              )}
              <button
                type="button"
                onClick={resetToLobby}
                className="w-full rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white/80 hover:bg-white/10"
              >
                対戦を抜ける（不戦敗になります）
              </button>
            </>
          )}

          {phase === "result" && endInfo && (
            <div className={`relative overflow-hidden rounded-2xl border p-4 text-center ${isJokerFsDirect ? "border-red-500/50 bg-red-950/40" : "border-white/15 bg-white/5"}`}>
              {/* 196L: 紙吹雪 (段階 1 以降。ClickerGame と同じ fixed 全画面・12 枚)。 */}
              {resultStage >= 1 && resultConfetti.length > 0 && (
                <div className="pointer-events-none fixed inset-0 z-[60] overflow-hidden" aria-hidden>
                  {resultConfetti.map((c) => (
                    <span
                      key={c.id}
                      className="absolute block rounded-[2px]"
                      style={{ left: `${c.left}%`, top: -16, width: c.size, height: c.size * 0.6, backgroundColor: c.color, animation: `fg-confetti-fall ${c.dur}s ${c.delay}s linear forwards` }}
                    />
                  ))}
                </div>
              )}
              {/* 段階表示 (138 / V-T3c): 0 = GAME!/TIME! + 勝利！ → 1 = 勝利ポーズ → 2 = パネル。 */}
              {resultStage === 0 && (
                <>
                  {/* V-2911-NEW196: ジョーカーの切りふだ直行 (総攻撃スプラッシュのまま。「WINS!」は出さず
                      怪盗団のセリフを表示。音声素材は使わない)。 */}
                  {isJokerFsDirect ? (
                    <>
                      <div className="fg-game-in fg-font font-black text-6xl tracking-widest text-red-500 drop-shadow-[0_4px_20px_rgba(0,0,0,0.9)]">
                        総攻撃
                      </div>
                      <div className="fg-fade-up fg-font mt-1 text-3xl font-black text-white">「{JOKER_FS_QUOTE}」</div>
                    </>
                  ) : (
                    <>
                      {/* V-T6b-R: 本家は Brawl 以降「GAME!」は緑。TIME! は白のまま。 */}
                      <div className={`fg-game-in fg-font font-black text-6xl tracking-widest drop-shadow-[0_4px_20px_rgba(0,0,0,0.9)] ${hud?.timeoutWin ? "text-white" : "text-green-400"}`}>
                        {hud?.timeoutWin ? "TIME!" : "GAME!"}
                      </div>
                      <div className="fg-fade-up fg-font mt-1 text-3xl font-black text-white">{isNoContest ? "ノーコンテスト" : isDraw ? "引き分け" : iWon ? "勝利！" : "敗北…"}</div>
                      {endReasonText && <p className="mt-1 text-sm text-white/70">{endReasonText}</p>}
                    </>
                  )}
                  <p className="mt-1 text-xs font-bold text-white/60">Enter で次へ</p>
                </>
              )}
              {resultStage === 1 && hud && (
                <>
                  {/* V-2911-NEW212: 勝者色への色染め＋斬撃風の画面遷移 (勝利ポーズ段階の開始時)。
                      本家はスマブラ4の記述で、Ultimate での明文は未確認。 */}
                  {!isDraw && !isNoContest && !isJokerFsDirect && (
                    <>
                      <div className="fg-winner-tint" aria-hidden style={{ backgroundColor: COLORS[(endInfo.winner ?? 1) - 1] ?? "#ffffff" }} />
                      <div className="fg-slash-sweep" aria-hidden />
                    </>
                  )}
                  {isJokerFsDirect ? (
                    /* V-2911-NEW196: 切りふだ直行は勝利ポーズを出さずスプラッシュのまま。 */
                    <>
                      <div className="fg-game-in fg-font font-black text-6xl tracking-widest text-red-500 drop-shadow-[0_4px_20px_rgba(0,0,0,0.9)]">
                        総攻撃
                      </div>
                      <div className="fg-fade-up fg-font mt-1 text-3xl font-black text-white">「{JOKER_FS_QUOTE}」</div>
                    </>
                  ) : isDraw ? (
                    <div className="fg-fade-up mt-3 flex items-end justify-center gap-4">
                      {hud.players.map((p) => (
                        <div key={p.name} className="flex flex-col items-center gap-1">
                          <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-black text-white">{isNoContest ? "ノーコンテスト" : "引き分け"}</span>
                          {/* V-2911-NEW205: No Contest はキャラ別サイズ (クッパ・ガノンドロフ 0.8倍、ベヨネッタ・キャプテン・ファルコン 1.25倍。倍率は暫定値)。 */}
                          <FighterRenderThumb charId={p.charId} size={isNoContest ? noContestResultSize(88, p.charId) : 88} />
                          <span className="fg-font text-base font-black text-white">{p.name}</span>
                          <span className="text-xs font-black text-yellow-300">🪙 {fighterGold(p.kos, false)} G</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="fg-fade-up mt-3 flex items-end justify-center gap-6">
                      {/* V-0906-6 / V-2911-NEW200: 敗者ウィンドウ (本家: 勝者は右にポーズ、敗者は左下の
                          小窓に出る。勝利ポーズ段階でも敗者全員を並べる)。 */}
                      {(() => {
                        const wChar = resultWinner?.charId ?? "mario";
                        const isTeam = hud.teamMode === true;
                        // V-2911-NEW198: チーム戦では勝ちチーム以外が敗者。勝利チームのチームメイトも
                        // 映るが、ジョーカー／セフィロスが勝利チームのリーダーのときは映らない (本家)。
                        const wTeam = isTeam ? (endInfo.winningTeam ?? hud.players[(endInfo.winner ?? 1) - 1]?.team ?? -1) : -1;
                        const losers = isTeam && wTeam >= 0
                          ? resultOthers.filter(({ slot }) => (hud.players[slot - 1]?.team ?? -1) !== wTeam)
                          : resultOthers;
                        const mates = isTeam && wTeam >= 0 && wChar !== "joker" && wChar !== "sephiroth"
                          ? hud.players.map((p, i) => ({ p, slot: i + 1 })).filter(({ p, slot }) => slot !== endInfo.winner && p.team === wTeam)
                          : [];
                        return (
                          <>
                            {losers.map(({ p: op, slot: oslot }) => (
                              <div key={oslot} className="flex flex-col items-center gap-1 rounded-2xl border border-white/20 bg-slate-900/70 px-3 py-2">
                                <span className="rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-black text-white/80">{resultRanked.findIndex((r) => r.slot === oslot) + 1}位</span>
                                {/* V-1706-13: 敗者の拍手 (本家: 敗者ウィンドウでキャラ固有の拍手アニメ。
                                    専用アートはないため、既存ポートレートに拍手の上下動を付ける近似)。 */}
                                {/* V-2911-NEW192: 敗者の拍手はキャラ別 (プリン・ミュウツー・アイスクライマーは拍手せず、ワリオは挑発)。 */}
                                <span className={loserResultAnimClass(op.charId)}>
                                <FighterRenderThumb charId={op.charId} size={64} />
                                </span>
                                <span className="fg-font text-xs font-black text-white">{op.name}</span>
                              </div>
                            ))}
                            <div className={`flex flex-col items-center gap-2 ${wChar === "joker" ? "fg-victory-joker-bg rounded-2xl px-2 py-1" : ""}`}>
                              {/* V-T3d: 勝利ポーズ (VICTORY_POSES は説明文のみで専用アートがないため、3 枠は構図違いで表示する。上=全身・右=顔アップ・左=全身大)。
                                  V-1706-13: 枠ごとに違う動きを付ける (0=ズームイン、1=スウェイ、2=バウンス)。
                                  V-2911-NEW198/NEW199: チーム戦はカメラ固定 (ジョーカーだけ動くカメラ)、
                                  ジョーカー／サイモンはキャラ別演出。専用の勝利アニメ本体はアートが必要なため未対応。 */}
                              <span key={victoryPoseIdx} className={victoryPoseClass(wChar, victoryPoseIdx, isTeam)}>
                              <FighterRenderThumb
                                key={victoryPoseIdx}
                                charId={wChar}
                                size={victoryPoseIdx === 2 ? 150 : 120}
                                face={victoryPoseIdx === 1}
                              />
                              </span>
                              <span className="fg-font text-base font-black text-white">{resultWinner?.name ?? ""}</span>
                              {/* V-2911-NEW198: チーム戦の勝利チームメイト (ジョーカー／セフィロスがリーダーのときは出ない)。 */}
                              {mates.length > 0 && (
                                <div className="flex items-end justify-center gap-2">
                                  {mates.map(({ p: mate, slot: mslot }) => (
                                    <div key={mslot} className="flex flex-col items-center gap-0.5">
                                      <FighterRenderThumb charId={mate.charId} size={48} />
                                      <span className="fg-font text-[10px] font-black text-white/85">{mate.name}</span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </>
                        );
                      })()}
                    </div>
                  )}
                </>
              )}
              {resultStage >= 2 && hud && (
                <>
                  <div className="fg-fade-up fg-font text-3xl font-black text-white">{isNoContest ? "ノーコンテスト" : isDraw ? "引き分け" : iWon ? "勝利！" : "敗北…"}</div>
                  {endReasonText && <p className="mt-1 text-sm text-white/70">{endReasonText}</p>}
                  {/* P1-1: クイックプレイの試合だった場合に表示。 */}
                  {endInfo.quickplay && <p className="mt-1 text-xs font-bold text-amber-200">クイックプレイ</p>}
                  {/* O-ELITE-UI: エリート対戦だった場合の表示。 */}
                  {endInfo.elite && <p className="mt-1 text-xs font-black text-amber-300">エリートスマッシュ</p>}
                  {/* R-1906-NEW7: セット戦の勝敗 (アリーナのリマッチ)。 */}
                  {setFirstToOnline > 0 && setWinsOnline.length > 0 && (
                    <p className="mt-1 text-sm font-black text-white">
                      セット {setWinsOnline.map((w, i) => `P${i + 1} ${w}勝`).join(" ／ ")}（先に{setFirstToOnline}勝）{setDecidedOnline ? " ・ セット決着！" : ""}
                    </p>
                  )}
                  {/* N-QP-TEAM: チーム戦の勝ちチーム。 */}
                  {hud.teamMode && !isDraw && !isNoContest && endInfo.winningTeam != null && endInfo.winningTeam >= 0 && (
                    <p className="mt-1 text-xs font-black text-white">🏆 {endInfo.winningTeam === 0 ? "赤チーム" : "青チーム"}の勝利</p>
                  )}
                  {/* R-P1-7: 引き分けは両者を対等に並べる (勝者・敗者の区別なし)。 */}
                  {isDraw ? (
                    <div className="mt-3 flex items-end justify-center gap-4">
                      {hud.players.map((p) => (
                        <div key={p.name} className="flex flex-col items-center gap-1">
                          <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-black text-white">{isNoContest ? "ノーコンテスト" : "引き分け"}</span>
                          {/* V-2911-NEW205: No Contest はキャラ別サイズ (クッパ・ガノンドロフ 0.8倍、ベヨネッタ・キャプテン・ファルコン 1.25倍。倍率は暫定値)。 */}
                          <FighterRenderThumb charId={p.charId} size={isNoContest ? noContestResultSize(88, p.charId) : 88} />
                          <span className="fg-font text-base font-black text-white">{p.name}</span>
                          <span className="text-xs font-black text-yellow-300">🪙 {fighterGold(p.kos, false)} G</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <>
                      {/* 勝者 (大) + その他 (小・順位付き)。本家のリザルト画面の配置。 */}
                      <div className="mt-3 flex items-end justify-center gap-4">
                        {resultOthers.map(({ p: op, slot: oslot }) => (
                          <div key={oslot} className="flex flex-col items-center gap-1">
                            <span className="text-[10px] font-bold text-white/50">{resultRanked.findIndex((r) => r.slot === oslot) + 1}位</span>
                            <FighterRenderThumb charId={op.charId} size={56} face />
                            <span className="fg-font text-xs font-bold text-white/80">{op.name}</span>
                          </div>
                        ))}
                        <div className="flex flex-col items-center gap-1">
                          <FighterRenderThumb charId={resultWinner?.charId ?? "mario"} size={120} />
                          <span className="fg-font text-base font-black text-white">{resultWinner?.name ?? ""}</span>
                          {/* V-1706-13: 獲得ゴールド (本家: 肖像の右下に「Gold Earned」と金貨アイコン＋数値)。 */}
                          <span className="text-xs font-black text-yellow-300">🪙 Gold Earned {fighterGold(resultWinner?.kos ?? 0, true)} G</span>
                        </div>
                      </div>
                    </>
                  )}
                  {/* パネル: KOs / Falls / SDs / 与ダメ / 被ダメ (196L: 本家にない Total は削除)。 */}
                  <div className="mt-3 grid grid-cols-2 gap-2 text-left">
                    {hud.players.map((p, i) => {
                      const slot = i + 1;
                      const isWinner = endInfo.winner === slot;
                      // N-FFA-UI: 順位 (残ストック → KOs → 与ダメージ)。
                      const rank = resultRanked.findIndex((r) => r.slot === slot) + 1;
                      // O-NEW95: 戦闘力は「試合前 → 試合後」の2値表示 (N-RESULT-GSPDELTA:
                      // +/- の差分数字は本家での明示が未確認のため出さない)。before が無い
                      // 旧形式の ratings では試合後の値だけ出す。
                      const d = endInfo.ratings?.find((r) => r.slot === slot) ?? null;
                      return (
                      <div key={p.name} className={`rounded-2xl p-3 tabular-nums ${isWinner ? "bg-yellow-400/15 ring-1 ring-yellow-300/50" : "bg-white/5"}`}>
                        <div className="flex items-center justify-between gap-2">
                          <span className="fg-font text-sm font-black text-white">{isNoContest ? "ノーコンテスト" : isDraw ? "引き分け" : `${rank}位`} {p.name}</span>
                          <span className="flex shrink-0 items-center gap-2">
                            {isWinner && <span className="text-sm text-yellow-300">👑</span>}
                            {/* O-NEW90: 対戦相手を通報する (自分以外・userId が分かる場合のみ)。 */}
                            {slot !== mySlot && opponentsRef.current.get(slot) && (
                              <button
                                type="button"
                                onClick={() => { setReportTarget({ userId: opponentsRef.current.get(slot) as string, name: p.name }); setReportDetails(""); setReportError(null); }}
                                className="rounded-full bg-white/10 px-2.5 py-1 text-xs font-bold text-white/80 hover:bg-white/20 active:scale-95"
                              >
                                通報
                              </button>
                            )}
                          </span>
                        </div>
                        <div className="mt-1 text-xs leading-relaxed text-white/80">
                          <div>KOs {p.kos} ／ Falls {p.koCount} ／ SDs {p.sd ?? 0}</div>
                          <div>与ダメージ {Math.round(p.dealt)}% ／ 被ダメージ {Math.round(p.taken)}%</div>
                          <div>回復量 {Math.round(p.totalHeal)}% ／ 最高蓄積 {Math.round(p.peakDamage)}%</div>
                          {/* V-2911-NEW186: 速度は本家の km/h。detailStats は m/s 保存のため表示で ×3.6。 */}
                          <div>ふっとばし距離 {p.maxLaunchDist.toFixed(1)}m ／ 最大ふっとび速度 {((detailStats?.maxLaunchSpeed[slot - 1] ?? 0) * 3.6).toFixed(1)}km/h</div>
                          <div>地上 {fmtStatTime(p.groundTime)} ／ 空中 {fmtStatTime(p.airTime)}</div>
                          <div>泳いだ時間 {fmtStatTime(p.swimTime ?? 0)}</div>
                          <div>命中率 {p.attacksThrown > 0 ? `${Math.round((p.attacksHit / p.attacksThrown) * 100)}%` : "—"} ／ 最大ふっとばし速度 {((detailStats?.maxLauncherSpeed[slot - 1] ?? 0) * 3.6).toFixed(1)}km/h</div>
                          <div>地上攻撃 {detailStats?.groundAttacks[slot - 1] ?? 0} ／ 空中攻撃 {detailStats?.airAttacks[slot - 1] ?? 0} ／ スマッシュ攻撃 {detailStats?.smashAttacks[slot - 1] ?? 0}</div>
                          <div>つかみ {detailStats?.grabs[slot - 1] ?? 0} ／ 投げ {detailStats?.throws[slot - 1] ?? 0} ／ 崖つかみ {detailStats?.edgeGrabs[slot - 1] ?? 0} ／ 飛び道具 {detailStats?.projectiles[slot - 1] ?? 0}</div>
                          <div>拾ったアイテム {p.itemsGrabbed ?? 0}</div>
                          <div>切りふだ {p.fsUsed ?? 0}回</div>
                          {hud.teamMode && <div>チーム攻撃 {p.teamAttacks ?? 0}</div>}
                          <div>最長無攻撃 {fmtStatTime(Math.max(p.longestNoAttack, hud.fightTime - p.lastAttackAt))}</div>
                          <div>変身時間 {fmtStatTime(p.transformTime ?? 0)}</div>
                          {d && (
                            <div className="font-bold text-amber-200">戦闘力 {typeof d.before === "number" ? `${d.before.toLocaleString()} → ${d.after.toLocaleString()}` : d.after.toLocaleString()}</div>
                          )}
                          {/* O-RGSP: その試合後のロースター戦闘力 (クイックプレイのみ)。 */}
                          {d && typeof d.rosterGsp === "number" && (
                            <div className="font-bold text-white/60">ロースター戦闘力 {d.rosterGsp.toLocaleString()}</div>
                          )}
                          {/* O-ELITE-UI: この試合でエリートに入った・追い出された場合の通知。 */}
                          {d && d.eliteBefore === false && d.eliteAfter === true && (
                            <div className="font-black text-amber-300">エリートに入りました！</div>
                          )}
                          {d && d.eliteBefore === true && d.eliteAfter === false && (
                            <div className="font-bold text-white/80">エリートから外れました</div>
                          )}
                        </div>
                      </div>
                      );
                    })}
                  </div>
                  {hud.lastKoSlot >= 0 && (
                    <p className="mt-1 text-xs text-white/50">最終撃墜：{hud.players[hud.lastKoSlot]?.name ?? ""} {Math.round(hud.lastKoDamage)}%</p>
                  )}
                  <p className="mt-2 text-sm text-white/80 tabular-nums">
                    時間 {Math.floor(hud.fightTime / 60)}:{String(Math.floor(hud.fightTime % 60)).padStart(2, "0")}
                    {hud.timeoutWin ? "（時間切れ）" : ""}
                  </p>
                  {/* V-1706-13: 獲得ゴールドは勝者の肖像の下に表示する (上の Gold Earned 行)。 */}
                  {/* N-REPLAY-ONL: オンラインリプレイの保存 (スナップショット方式・最大10件)。 */}
                  {replayMatchRef.current && replayFramesRef.current.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        const meta = replayMatchRef.current;
                        if (!meta) return;
                        const entry: OnlineReplayEntry = { ...meta, frames: [...replayFramesRef.current] };
                        setOnlineReplays(saveOnlineReplay(entry));
                        showOnlineToast("リプレイを保存しました");
                      }}
                      className="mt-2 rounded-xl bg-white/10 px-4 py-2 text-sm font-bold text-white hover:bg-white/20 active:scale-95"
                    >
                      リプレイを保存する
                    </button>
                  ) : (
                    <p className="mt-1 text-xs text-white/50">リプレイの記録がありません</p>
                  )}
                  {/* N-REPLAY-ONL2-2: 入力データの保存 (JSON ダウンロード。v2 は
                      試合設定つきで、渡した相手も 1F 単位で再生できる)。
                      2〜8人対戦を記録する。部屋を抜けると取れなくなるため結果画面で押すこと。 */}
                  <button
                    type="button"
                    disabled={downloadingReplayInputs}
                    onClick={() => { void downloadOnlineReplayInputs(); }}
                    className="mt-2 rounded-xl bg-white/10 px-4 py-2 text-sm font-bold text-white hover:bg-white/20 active:scale-95 disabled:opacity-40"
                  >
                    {downloadingReplayInputs ? "取得中…" : "入力データを保存する"}
                  </button>
                  {/* N-REPLAY-ONL2-2: 共有リプレイへアップロード (ID で共有できる)。
                      自分のアップロードはロビーの一覧から再生・削除できる。 */}
                  <button
                    type="button"
                    disabled={uploadingReplay}
                    onClick={() => { void uploadInputReplay(); }}
                    className="mt-2 rounded-xl bg-white/10 px-4 py-2 text-sm font-bold text-white hover:bg-white/20 active:scale-95 disabled:opacity-40"
                  >
                    {uploadingReplay ? "アップロード中…" : "共有リプレイにアップロード"}
                  </button>
                  {uploadedReplayId && (
                    <p className="mt-1 text-xs font-bold text-emerald-300">共有ID: {uploadedReplayId}（ロビーの共有リプレイ一覧から再生できます）</p>
                  )}
                </>
              )}
              {/* R-P1-2: 再表示で hud (スナップショット) が無い場合の簡易パネル。
                  ratings には両者の charId が載っているため勝敗表示だけは出せる。
                  詳細な戦績 (KOs・与ダメージ等) はスナップショット由来のため表示できない。 */}
              {resultStage >= 2 && !hud && resultRedisplay && endInfo && (
                <>
                  <div className="fg-fade-up fg-font text-3xl font-black text-white">{isNoContest ? "ノーコンテスト" : isDraw ? "引き分け" : iWon ? "勝利！" : "敗北…"}</div>
                  {endReasonText && <p className="mt-1 text-sm text-white/70">{endReasonText}</p>}
                  {endInfo.quickplay && <p className="mt-1 text-xs font-bold text-amber-200">クイックプレイ</p>}
                  {endInfo.elite && <p className="mt-1 text-xs font-black text-amber-300">エリートスマッシュ</p>}
                  <div className="mt-3 flex items-end justify-center gap-4">
                    {[1, 2].map((slot) => {
                      const d = endInfo.ratings?.find((r) => r.slot === slot) ?? null;
                      const cId = (d?.charId ?? (slot === 1 ? "mario" : "link")) as CharacterId;
                      return (
                        <div key={slot} className="flex flex-col items-center gap-1">
                          {isDraw ? (
                            <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-black text-white">{isNoContest ? "ノーコンテスト" : "引き分け"}</span>
                          ) : endInfo.winner === slot ? (
                            <span className="text-[10px] font-bold text-white/50">1位</span>
                          ) : (
                            <span className="text-[10px] font-bold text-white/50">敗者</span>
                          )}
                          <FighterRenderThumb charId={cId} size={88} />
                          <span className="fg-font text-base font-black text-white">{getCharacter(cId).name}</span>
                          {d && (
                            <span className="text-xs font-bold text-amber-200">戦闘力 {typeof d.before === "number" ? `${d.before.toLocaleString()} → ${d.after.toLocaleString()}` : d.after.toLocaleString()}</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <p className="mt-2 text-xs text-white/60">再表示のため、詳細な戦績（KOs・与ダメージ等）は表示できません。</p>
                </>
              )}
              {/* P1-3 敗者のカウンターピック: 敗者は次戦のステージを指名できる。
                  指名しない場合は同じステージのまま。
                  O-QCHAR: クイックプレイに敗者のカウンターピックはない (本家通り)。 */}
              {!iWon && !isDraw && !spectating && rematchState === "idle" && !endInfo.quickplay && (
                <div className="mt-3 rounded-xl border border-white/15 bg-white/5 px-4 py-3 text-left">
                  <div className="text-xs font-bold text-white/85">敗者のカウンターピック — 次のステージを指名できます</div>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {STAGE_SELECT_ORDER.map((id) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setCounterPickStage(counterPickStage === id ? null : id)}
                        className={`rounded-full px-2 py-1 text-[11px] font-bold transition active:scale-95 ${
                          counterPickStage === id ? "bg-yellow-300 text-slate-900" : "bg-white/10 text-white/80 hover:bg-white/20"
                        }`}
                      >
                        {getStageCached(id).name}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1 text-[11px] text-white/50">
                    {counterPickStage
                      ? `指名中：${getStageCached(counterPickStage).name}（「もう一度対戦する」でこのステージになります）`
                      : "指名しない場合は同じステージのままです。"}
                  </p>
                </div>
              )}
              {rematchState === "waiting" && counterPickStage && (
                <p className="mt-2 text-xs font-bold text-amber-200">「{getStageCached(counterPickStage).name}」を指名して申し込み中です</p>
              )}
              {rematchState === "waiting" && waitingChangeChar && (
                <p className="mt-2 text-xs font-bold text-sky-200">「{getCharacter(waitingChangeChar).name}」に変えて再戦を申し込み中です</p>
              )}
              {/* P1-3 キャラ変え再戦: 同じ部屋のままキャラを選び直して申し込む。
                  O-QCHAR: クイックプレイのリマッチでキャラ変更はできない (本家通り)。 */}
              {changeCharOpen && !spectating && rematchState === "idle" && !endInfo.quickplay && !setActiveOnline && (
                <div className="mt-3 rounded-xl border border-sky-400/40 bg-sky-500/10 px-4 py-3 text-left">
                  <div className="text-sm font-bold text-sky-100">キャラを変えて再戦</div>
                  <p className="mt-0.5 text-xs text-sky-200/80">同じ部屋のまま、新しいキャラで再戦します。相手が断れば結果画面に戻ります。</p>
                  <div className="mt-2 grid grid-cols-3 gap-1">
                    {CHARACTER_LIST.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => { playOnlineSfx("select"); setChangeCharId(c.id); }}
                        className={`rounded-lg px-2 py-1.5 text-xs font-bold transition active:scale-95 ${
                          changeCharId === c.id ? "bg-yellow-300 text-slate-900" : "bg-white/10 text-white/80 hover:bg-white/20"
                        }`}
                      >
                        {getCharacter(c.id).name}
                      </button>
                    ))}
                      <button
                        key="random"
                        type="button"
                        onClick={() => { playOnlineSfx("select"); setChangeCharId(randomCharId(changeCharId ?? undefined)); }}
                        className="rounded-lg px-2 py-1.5 text-xs font-bold transition active:scale-95 bg-white/10 text-white/80 hover:bg-white/20"
                      >
                        ? ランダム
                      </button>
                  </div>
                  {!iWon && counterPickStage && (
                    <p className="mt-2 text-xs font-bold text-amber-200">指名ステージ「{getStageCached(counterPickStage).name}」も一緒に送ります</p>
                  )}
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      onClick={handleChangeCharRematch}
                      className="game-btn-primary flex-1"
                    >
                      {getCharacter(changeCharId).name}で再戦を申し込む
                    </button>
                    <button
                      type="button"
                      onClick={() => setChangeCharOpen(false)}
                      className="rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white/80 hover:bg-white/10"
                    >
                      閉じる
                    </button>
                  </div>
                </div>
              )}
              {/* P0-3: リマッチ申し込みが来たらここで承諾・辞退する。
                  承諾すると同じ部屋・同じキャラで即再戦 (開始は fighter:start で届く)。
                  自分が申し込み済みの場合は相手の返答待ち表示にする。 */}
              {rematchState === "prompt" && !spectating && (
                <div className="mt-3 rounded-xl border border-sky-400/40 bg-sky-500/10 px-4 py-3 text-sm text-sky-100">
                  <p className="font-bold">{rematchFrom}さんがリマッチを希望しています</p>
                  {rematchChangeChar ? (
                    <p className="mt-0.5 text-xs text-sky-200/80">
                      キャラを変えて再戦します{rematchRequestChar ? `（相手の新しいキャラ：${getCharacter(rematchRequestChar).name}）` : ""}。あなたも新しいキャラを選べます。
                    </p>
                  ) : (
                    <p className="mt-0.5 text-xs text-sky-200/80">同じ部屋・同じキャラでもう一度対戦します。</p>
                  )}
                  {rematchPickStage && (
                    <p className="mt-0.5 text-xs font-bold text-amber-200">指名ステージ：{getStageCached(rematchPickStage).name}</p>
                  )}
                  {rematchChangeChar && (
                    <div className="mt-2 grid grid-cols-3 gap-1">
                      {CHARACTER_LIST.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => { playOnlineSfx("select"); setChangeCharId(c.id); }}
                          className={`rounded-lg px-2 py-1.5 text-xs font-bold transition active:scale-95 ${
                            changeCharId === c.id ? "bg-yellow-300 text-slate-900" : "bg-white/10 text-white/80 hover:bg-white/20"
                          }`}
                        >
                          {getCharacter(c.id).name}
                        </button>
                      ))}
                        <button
                          key="random"
                          type="button"
                          onClick={() => { playOnlineSfx("select"); setChangeCharId(randomCharId(changeCharId ?? undefined)); }}
                          className="rounded-lg px-2 py-1.5 text-xs font-bold transition active:scale-95 bg-white/10 text-white/80 hover:bg-white/20"
                        >
                          ? ランダム
                        </button>
                    </div>
                  )}
                  {/* P1-3: 敗者は承諾時に次戦のステージを指名できる。
                      O-QCHAR: クイックプレイに敗者のカウンターピックはない。 */}
                  {!iWon && !endInfo.quickplay && (
                    <div className="mt-2 text-left">
                      <div className="text-[11px] font-bold text-sky-200/80">敗者のカウンターピック（承諾時にこのステージになります）</div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {STAGE_SELECT_ORDER.map((id) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setCounterPickStage(counterPickStage === id ? null : id)}
                            className={`rounded-full px-2 py-1 text-[11px] font-bold transition active:scale-95 ${
                              counterPickStage === id ? "bg-yellow-300 text-slate-900" : "bg-white/10 text-white/80 hover:bg-white/20"
                            }`}
                          >
                            {getStageCached(id).name}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleRematchRespond(true)}
                      className="game-btn-primary flex-1"
                    >
                      承諾する
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRematchRespond(false)}
                      className="flex-1 rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white/80 hover:bg-white/10"
                    >
                      断る
                    </button>
                  </div>
                </div>
              )}
              {/* P2-6: 相手が抜けた後の再招待。同じ設定で新しい部屋を作り、コード・DM招待画面へ。 */}
              {opponentLeft && rematchState === "idle" && (
                <div className="mt-3 rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
                  <p className="font-bold">相手が退出しました</p>
                  <p className="mt-0.5 text-xs text-amber-200/80">この部屋でのリマッチはできません。同じ設定で新しい部屋を作って招待し直せます。</p>
                  <button
                    type="button"
                    onClick={() => { playOnlineSfx("confirm"); setOpponentLeft(false); void handleCreate(); }}
                    className="game-btn-primary mt-2"
                  >
                    新しい部屋を作って招待する
                  </button>
                </div>
              )}
              {/* O-ELITE-UI: エリートの出入りでリマッチ不可の場合の表示 (本家 v4.0.0 通り)。 */}
              {endInfo.rematchAllowed === false && (
                <p className="mt-3 text-xs font-bold text-amber-200">エリートの出入りのため、この試合ではリマッチできません。ロビーに戻ってください。</p>
              )}
              {/* R-P1-6: リマッチの受付期限 (終了から180秒)。 */}
              {endInfo.rematchAllowed !== false && rematchRemainSec != null && !rematchExpired && (
                <p className="mt-2 text-center text-xs font-bold text-white/60">リマッチ受付：残り{rematchRemainSec}秒</p>
              )}
              {rematchExpired && (
                <p className="mt-2 text-center text-xs font-bold text-amber-200">リマッチの受付は終了しました（終了から180秒）。ロビーに戻ってください。</p>
              )}
              <div className="mt-4 flex gap-2">
                <FullscreenButton isFullscreen={isFullscreen} onToggle={toggleFullscreen} className="flex-1 rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white/80 hover:bg-white/10 inline-flex items-center justify-center gap-1" />
                <button
                  type="button"
                  onClick={() => { playOnlineSfx("back"); resetToLobby(); }}
                  className="flex-1 rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white/80 hover:bg-white/10"
                >
                  ロビーに戻る
                </button>
                {onBackToTitle && (
                  <button
                    type="button"
                    onClick={handleBackToTitle}
                    className="flex-1 rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white/80 hover:bg-white/10"
                  >
                    タイトルに戻る
                  </button>
                )}
                {spectating ? null : rematchState === "waiting" ? (
                  <button
                    type="button"
                    disabled
                    className="game-btn-primary flex-1 opacity-70"
                  >
                    相手の返答を待っています…{rematchRemainSec != null ? `（残り${rematchRemainSec}秒）` : ""}
                  </button>
                ) : rematchState === "prompt" ? (
                  <button
                    type="button"
                    disabled
                    className="game-btn-primary flex-1 opacity-70"
                  >
                    リマッチの返答待ちです{rematchRemainSec != null ? `（残り${rematchRemainSec}秒）` : ""}
                  </button>
                ) : endInfo.rematchAllowed === false ? null : rematchExpired ? (
                  <button
                    type="button"
                    disabled
                    className="game-btn-primary flex-1 opacity-50"
                  >
                    リマッチの受付は終了しました
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleRematch}
                    className="game-btn-primary flex-1"
                  >
                    {setActiveOnline ? "次の試合へ" : "もう一度対戦する"}
                  </button>
                )}
                {/* P1-3: キャラを変えて再戦する (同じ部屋のまま選び直す)。
                    O-QCHAR: クイックプレイのリマッチでキャラ変更はできない。 */}
                {rematchState === "idle" && !spectating && !rematchExpired && !endInfo.quickplay && endInfo.rematchAllowed !== false && !setActiveOnline && (
                  <button
                    type="button"
                    onClick={() => { setChangeCharId(charId); setChangeCharOpen((v) => !v); }}
                    className="flex-1 rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white/80 hover:bg-white/10"
                  >
                    {changeCharOpen ? "キャラ選択を閉じる" : "キャラを変えて再戦"}
                  </button>
                )}
              </div>
              <p className="mt-2 text-center text-xs font-bold text-white/60">
                {spectating ? "リマッチ後の試合もこのまま観戦できます" : endInfo.rematchAllowed === false ? "リマッチはできません（エリートの出入りのため）" : rematchExpired ? "リマッチの受付は終了しました" : changeCharOpen ? "キャラを選んで「〜で再戦を申し込む」を押してください" : rematchState === "prompt" ? "Enter：リマッチを承諾する" : rematchState === "waiting" ? "相手の返答待ちです" : "Enter：もう一度対戦する"}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
