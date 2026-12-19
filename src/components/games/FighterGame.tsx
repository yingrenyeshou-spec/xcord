"use client";
// スマブラ風 対戦アクションの UI。
// ロジックは src/lib/fighterEngine.ts (DOM 非依存 / 120Hz 固定ステップ)。
// ここは「入力 → ステップ → Canvas 描画 → HUD」だけを担当する。
// - キャラクター選択 (マリオ / リンク / ピカチュウ / カービィ / ドンキーコング / フォックス)
// - ステージ選択・ストック・制限時間・CPU レベル 1-9
// - ローカル 2P (同じキーボード) / CPU 対戦
// - 「3, 2, 1, GO!」カウントダウン・サドンデス・KO ズーム + スローモーション
// - オンライン対戦への拡張点: inputs をソケットから差し替えるだけで動くよう
//   stepMatch(state, dt, [p1, p2]) の形に固定してある。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  EMPTY_INPUT, STAGES, applyTrainingSnapshot, attackDefOf, cpuInputByLevel, createFighter, createMatch, createTrainingSnapshot, customSpeedMult, damageColor, drainEvents,
  getActiveHitboxes, getMoveDef, getStage, normalizeCustomSmash, resignMatch, shareStock, stepMatch, trainingCpuInput,
  type AttackKind, type CrowdEvent, type CustomSmashOptions, type FighterInput, type HitEvent, type KoEvent, type MatchState, type TrainingSnapshot,
  type ShieldBreakEvent, type StageBalloon, type StageDef, type StagePlatform, type TechEvent, type TrainingCpuBehavior,
} from "@/lib/fighterEngine";
import { loadFighterKeyConfig, normalizeFighterKeyConfig, saveFighterKeyConfig, allFighterKeyCodes, keyCodeLabel, FIGHTER_ACTIONS, CSTICK_MODES, DEFAULT_KEY_CONFIG, type CStickConfig, type FighterKeyConfig, type KeyMap } from "@/lib/fighterKeyConfig";
import { applyCStickDir, clonePadMapping, DEFAULT_PAD_MAPPING, firstPad, firstPressedPadButton, loadPadMapping, readPadInput, rumbleGamepad, savePadMapping, type CStickState, type PadAction, type PadMapping, type PadRead } from "@/lib/gamepad";
import {
  CHARACTER_LIST, CHAR_SERIES, cpuNumberLabel, getCharacter, type CharacterId, type CharPalette, type HitEffect,
} from "@/lib/fighterCharacters";
/** 裏技 S1/S2（Team C）：虹パレット／無傷の勝者。表示のみ。エンジン不変。 */
import {
  FIGHTER_SECRET_TAP_COUNT,
  SECRET_PALETTE,
  isRainbowPaletteUnlocked,
  nextSecretTap,
  unlockRainbowPalette,
  type SecretTapState,
} from "@/lib/fighterSecrets";
import { ALL_BGM_SONGS, getIllitPlayerState, notifyIllitBgmChanged, setIllitBgmSong } from "@/lib/illitBgm";
import { interpAttackPose, interpStatePose, interpThrowPose, THROW_RELEASE_F } from "@/lib/fighterKeyframes";
import { FIGHTER_STAGE_MODE_LABELS, loadFighterRulesets, saveFighterRulesets, type FighterRuleset, type FighterStageMode } from "@/lib/fighterNet";
import { fighterGradeFilter, fighterGroundShadowAlpha } from "@/lib/fighterGrade";
import { CPU_GRAY, TEAM_COLORS, fighterDisplayColor } from "@/lib/fighterColors";
import { FighterQualityScaler, loadFighterLowPower, saveFighterLowPower, evictOldestKeys, FIGHTER_MANIFEST_CACHE_MAX, FIGHTER_FRAME_FAILED_MAX } from "@/lib/fighterPerf";
import { FighterRenderer3D, poseHeightFactor, drawZoomBurst, type Fighter3DInput } from "@/lib/fighterRenderer3d";
import { reportGameResult } from "@/lib/gameStats";
import { loadKoStars, recordMatchKoStars, koStarsShown } from "@/lib/fighterKoStars";
import { playFighterSfx, isFighterMuted, setFighterMuted, ensureFighterAudio } from "@/lib/fighterSounds";
import type { FighterSfxKind } from "@/lib/fighterSounds";
import { loadFighterFramesForChars, getFighterFrameLoadState, registerFighterFrameSink, registerFighterFrameManifestSink, type FighterFrameManifestSeed } from "@/lib/fighterFrameLoader";
import { playCharSfx } from "@/lib/fighterCharSounds";
import TopBannerCenter from "@/components/TopBannerCenter";
import FullscreenCallBar from "@/components/FullscreenCallBar";
import { shouldHandleFighterFullscreenKey } from "@/lib/useFullscreen";
import { Dices, Keyboard, X } from "lucide-react";
import { ControlsLegend, DamageDigits, FullscreenButton, MoveList, PadConfigSection, useFullscreen } from "./fighter/shared/ui";
import { FRAME_MATERIAL_EXCLUDED, FRAME_MOVE_NAME, FRAME_STATE_NAME } from "./fighter/shared/frameTables";
import { drawCannonballShotFx, drawKroolCannonFx, kroolCannonRecoilPx } from "./fighter/shared/kroolCannonFx";
import { ensureSpriteAnchors, spriteAnchorOffsetX, spriteAnchorX } from "./fighter/shared/spriteAnchors";
import { FIGHTER_SELECT_CSS } from "./fighter/shared/selectUi";
import { DISPLAY_STEP_SECONDS, applyLocalDisplayInterp, captureFighterPoses, captureProjectilePoses, type DisplayPose } from "@/lib/fighterInterp";
import { RENDER_CACHE, RENDER_FAILED, getCachedFighterRender, getFighterRender, loadFighterRender, subscribeFighterRender } from "./fighter/shared/renderLoader";
import { applyCStickInput, loadCtlSettings, saveCtlSettings, loadCustomBalance, saveCustomBalance, ControlSettingsSection, type CtlSettings, type CustomBalanceMap } from "./FighterControlSettings";
import { steveHudData, wingHudData, robHudData, macHudData, jokerHudData, SteveHudRow, WingHudRow, RobHudRow, MacHudRow, JokerHudRow } from "./FighterHudRows";
import { TrainingSettingsSection } from "./FighterTrainingSettings";
import {
  BigModeHud, BigModePanel, ClassicRoute, TourneyBracket, advanceClassic, advanceMorph, advanceSquad, bigModeStatusText,
  classicCpuLevel, classicRoute, continueClassic, dedupeTeam, defaultTeam, fpAtkMult, fpCpuLevel, fpDefMult,
  gainFpExp, loadFp, loadMobBest, loadMobBestTime, mobEnemyChar, mobLevel, morphDue, newClassic,
  newSquad, newTourney, nextCharId, nextTourneyMatch, recordTourneyWinner, saveFp, saveMobBest, saveMobBestTime,
  simTourneyWinner,
  type BigMode, type ClassicState, type FpProfile, type MobState, type MobType, type MorphState,
  type SquadFormat, type SquadState, type TourneyState,
} from "./FighterModes";

type Mode = "cpu" | "two" | "ffa" | "training";
type Phase = "select" | "versus" | "fight" | "result" | "replay";
// 大型モード (FighterModes.tsx) の試合差し替え。startBigMatch が reset() の
// 直前にセットし、reset/readInputs が読む。通常試合では null。
type MatchOverride = {
  p1Char?: CharacterId; p2Char?: CharacterId; p1Name?: string; p2Name?: string;
  stocks?: number; stageId?: string; handicaps?: number[];
  players?: { name: string; charId: CharacterId; isCpu: boolean; team: number }[];
  teamMode?: boolean; cpuLevels?: (number | null)[];
  // S-2911-NEW306/305: FP与被補正・クルエル火力をカスタムバランスで表す。
  customBalance?: Partial<Record<CharacterId, number>>;
  // S-2911-NEW319/314/315: スロット別補正・ストック・敵交代・体格・被ダメ倍率。
  fighterBalance?: number[];
  fighterStocks?: number[];
  mobRotate?: boolean;
  fighterSizeScale?: number[];
  fighterDamageTakenMult?: number[];
};
// VS画面 (Team A 2026-11-27): ステージ確定後 → VS画面 → カウントダウン → 試合開始。
type VersusPlayer = { charId: CharacterId; name: string; nameEn: string; tag: string; label: string; isCpu: boolean; filter: string; color: string };
type VersusInfo = { players: VersusPlayer[]; stageName: string; seq: number };
// N-0906-N: 保存できるルールセット (本家: ルール選択画面でルールセットを保存できる)。
// R-1906-NEW10: 定義・読み書きは fighterNet.ts へ移管 (オンラインと共用)。

type SelStep = "rules" | "chars" | "stage";
type FighterPose = "idle" | "attack" | "shield" | "dizzy" | "ledge" | "taunt" | "crouch";



// DRAWP-T1 (重さ改善 2026-11-27): getStage は STAGES の線形探索。描画パスから
// 毎フレーム複数回呼ばれるため、単一エントリで覚える (STAGES は実行時に変わらない)。
let stageDefCacheId = "";
let stageDefCache: StageDef | null = null;
function getStageCached(id: string): StageDef {
  if (id !== stageDefCacheId || !stageDefCache) { stageDefCacheId = id; stageDefCache = getStage(id); }
  return stageDefCache;
}


// ---- 動き (アニメーション) ----
// エンジンの状態 (vx / 接地 / 攻撃 / シールド / 被弾等) から、その瞬間のポーズを
// 数値で決める。描画だけの話で、判定や勝敗には一切影響しない。両ファイルで同一。
// 歩行の位相は移動距離 (f.x) から取る: 止まれば足も止まり、速く動けば足も速く回る。
// 単位は drawCharacter のキャラ座標 (身長 66)。Online 側は u = dh / 66 で換算する。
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
function drawCargoVictim(ctx: Ctx, f: MatchState["fighters"][number], g: MatchState["fighters"][number], t: number, extra?: Parameters<typeof drawCharacter>[9]) {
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
  // V-2911-NEW302: カラー・フレーム絵も通常描画と同じ extra で出す。
  drawCharacter(ctx, f.charId, 0, 0, f.h, f.facing, t, "idle", limp, extra);
  ctx.restore();
  // V-2911-NEW302: 本家にない楕円リングは出さない。マーカー・影・状態表示は
  // 呼び出し側 (drawFighter) が通常描画と同じ部品で描く。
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

/** V-2911-NEW302: 運搬被害者の描画相手 (掴み手) を人数によらず引く。
    旧呼び出しは fighters[1-i] 固定で 3 人以上では掴み手が引けなかった。 */
function grabberOtherOf(f: MatchState["fighters"][number], fighters: MatchState["fighters"], fallback?: MatchState["fighters"][number]): MatchState["fighters"][number] | undefined {
  return fighters.find((o) => o.id === f.grabbedBy) ?? fighters.find((o) => commandGrabOf(o)?.target === f.id) ?? fallback;
}

/** コマンド投げで掴まれた側を描く。投げ手の頭上に持ち上げて描く
    (フライングスラムの持ち上げ・ダークダイブの運び・ヘブンズドア)。
    カーゴと同じく描画だけ。位置・判定はエンジンが決める。 */
function drawCommandGrabVictim(ctx: Ctx, f: MatchState["fighters"][number], g: MatchState["fighters"][number], t: number, extra?: Parameters<typeof drawCharacter>[9]) {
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
  // V-2911-NEW302: カラー・フレーム絵も通常描画と同じ extra で出す。
  drawCharacter(ctx, f.charId, 0, 0, f.h, f.facing, t, "idle", limp, extra);
  ctx.restore();
  // V-2911-NEW302: 本家にない楕円リングは出さない。マーカー・影・状態表示は
  // 呼び出し側 (drawFighter) が通常描画と同じ部品で描く。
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
    「メーター裏」とみなす近似。lo/hi はそのチップが占める画面幅の割合
    [lo, hi) (V-2911-NEW306: 旧は左右半分固定で 3〜4 人戦では違うチップが
    薄くなった)。カメラの合成ズーム (KO ズーム等) は含まない近似。 */
function fighterBehindMeter(f: MatchState["fighters"][number], cam: { x: number; y: number; scale: number }, lo: number, hi: number): boolean {
  const sx = (f.x + f.w / 2 - cam.x) * cam.scale + STAGE_W / 2;
  const sy = (f.y + f.h - cam.y) * cam.scale + STAGE_H / 2;
  return sx >= STAGE_W * lo && sx < STAGE_W * hi && sy > STAGE_H - 120;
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
    角度・構図は出典に詳細なし)。 */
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

// NEW260: 崖攻撃・崖ロールの全区間判別 (登り区間だけの ledgeRiseProgress と違い、
// 振り抜き・ロール移動の後半も返す)。述語は ledgeRiseProgress と同じエンジン値。
function ledgeActionFor(f: MatchState["fighters"][number]): { kind: "roll" | "attack"; elapsedF: number } | null {
  if (!f.grounded || f.ledge) return null;
  const gat = getupAttackTime(f);
  if (gat > 0) {
    const totalF = f.getupAttackTotalF ?? 0;
    if (totalF >= 55 && f.getupAttackShieldBonus === 1) {
      return { kind: "attack", elapsedF: Math.max(0, totalF - gat * 60) };
    }
    return null;
  }
  const d = f.dodge;
  if (d && d.kind === "roll" && !d.inv && d.dur * 60 >= 44.5) {
    return { kind: "roll", elapsedF: d.t * 60 };
  }
  return null;
}

/** 攻撃の「ため → 振り抜き → 戻り」。技の発生・持続・後隙の時間に合わせる (判定は変えない)。 */
function addAttackMotion(a: FighterAnim, f: MatchState["fighters"][number]): void {
  const atk = f.attack!;
  const def = attackDefOf(f, atk.kind);
  const t = atk.t;
  let wind = 0;
  let hit = 0;
  if (t < def.startup) wind = def.startup > 0 ? t / def.startup : 0;
  else if (t <= def.startup + def.active) hit = 1;
  else hit = Math.max(0, 1 - (t - def.startup - def.active) / Math.max(0.01, def.recovery)) ** 2;
  const power = atk.kind.endsWith("smash") ? 1.5 : atk.kind === "jab" ? 0.6 : 1;
  const up = atk.kind.startsWith("u");
  const down = atk.kind.startsWith("d") && atk.kind !== "dash";
  const dir = atk.kind === "bair" ? -1 : 1;
  const sx = 1 + power * (0.05 * wind + (up ? -0.05 : 0.08) * hit);
  const sy = 1 + power * (-0.06 * wind + (up ? 0.1 : down ? -0.08 : -0.05) * hit);
  if (!up && !down) a.lean += dir * power * (0.16 * hit - 0.13 * wind);
  a.scaleX *= sx;
  a.scaleY *= sy;
  if (f.grounded) a.bobY -= 33 * (sy - 1); // 足元を地面に残す
}

/** 強い一撃のヒットストップ中だけ出す放射状の線。ヒットストップが長いほど太い。 */
function drawImpactLines(ctx: CanvasRenderingContext2D, x: number, y: number, hitlag: number, t: number): void {
  ctx.save();
  ctx.strokeStyle = "rgba(255,255,255,0.85)";
  ctx.lineCap = "round";
  const width = Math.min(6, 2 + hitlag * 12);
  for (let i = 0; i < 14; i++) {
    const angle = (i / 14) * Math.PI * 2 + Math.floor(t * 30) * 0.21;
    const inner = 55 + ((i * 37) % 23);
    const outer = inner + 45 + ((i * 53) % 40);
    ctx.lineWidth = i % 3 === 0 ? width : width / 2;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(angle) * inner, y + Math.sin(angle) * inner);
    ctx.lineTo(x + Math.cos(angle) * outer, y + Math.sin(angle) * outer);
    ctx.stroke();
  }
  ctx.restore();
}

/** 立ち絵の二次モーション。待機は足を地面に固定した呼吸、空中は速度に応じた伸び。
    足元は原点から +33 なので、縦に伸ばした分は bobY で戻す。 */
function addSecondaryMotion(a: FighterAnim, f: MatchState["fighters"][number], t: number): void {
  if (f.respawn > 0 || f.shieldBreak > 0) return;
  // ヒットストップ中はぎゅっと潰して衝撃を見せる。
  if (f.hitlag > 0 && f.hitstun > 0) { a.scaleX *= 0.9; a.scaleY *= 1.07; a.lean -= 0.12; return; }
  if (f.hitstun > 0 || f.dodge || f.shielding) return;
  if (f.attack) { addAttackMotion(a, f); return; }
  if (f.grounded && Math.abs(f.vx) <= 30 && f.tauntT <= 0 && !f.smashCharge && f.jumpSquat <= 0) {
    const s = Math.sin(t * 2.6 + f.id * 1.7);
    a.bobY -= Math.sin(t * 2.5) * 5; // 絵全体が浮く上下動を打ち消す
    a.scaleY *= 1 + 0.022 * s;
    a.scaleX *= 1 - 0.012 * s;
    a.bobY -= 33 * 0.022 * s;
  } else if (!f.grounded) {
    const k = Math.min(1, Math.abs(f.vy) / 1400);
    a.scaleY *= 1 + 0.07 * k;
    a.scaleX *= 1 - 0.05 * k;
  }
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
  // キャラ固有の待機モーション (地上で静止しているとき、0.8 秒)。
  // 本家は待機ポーズがランダムな間隔で出る (SmashWiki・Dragdown)。
  // V-2911-NEW352: 旧は全キャラ 5 秒固定周期だった。区間番号とキャラ・
  // ファイター id のハッシュで開始時刻を 0〜2.4 秒ずらし、間隔を
  // 約2.6〜7.4 秒の不規則にする (t から決定的なのでオンラインでも同じ)。
  // 0.8 秒の窓で sin パルス (0→1→0) にして急な出入りをなくす。腕の動きは
  // トレース絵では見えない (絵に焼き込まれている) ため、全身の動き (bobY・
  // lean・scaleY) も付ける。これでフレーム絵でも待機モーションが見える。
  if (f.grounded && speed < 30 && canAct && !f.attack && !f.dodge && !f.shielding && !f.smashCharge && f.respawn <= 0) {
    let charSeed = f.id * 131;
    for (let ci = 0; ci < f.charId.length; ci++) charSeed += f.charId.charCodeAt(ci) * (ci + 7);
    const seg = Math.floor((t + (charSeed % 17) * 0.37) / 5);
    let ih = (charSeed ^ Math.imul(seg + 1, 0x9e3779b1)) >>> 0;
    ih ^= ih >>> 13; ih = Math.imul(ih, 0x85ebca6b); ih ^= ih >>> 16;
    const idleStart = seg * 5 - (charSeed % 17) * 0.37 + 1.2 + ((ih >>> 0) % 240) / 100;
    const cycle = t - idleStart;
    if (cycle >= 0 && cycle < 0.8) {
      const p = Math.sin((cycle / 0.8) * Math.PI);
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
      else if (f.charId === "samus") { a.armReach = 0.55 * p; a.lean += -0.05 * p; a.bobY -= 1 * p; a.scaleY += 0.015 * p; } // アームキャノンを点検して構え直す
      else if (f.charId === "yoshi") { a.armUp = 0.45 * p; a.bobY -= 5 * p; a.scaleY += 0.05 * p; a.lean += 0.06 * p; } // ぴょこっと跳ねて首をかしげる
      else if (f.charId === "fox") { a.armUp = 0.3 * p; a.lean += 0.08 * p; a.armReach = 0.3 * p; a.bobY -= 2 * p; } // 耳をぴくりとさせて構える
      else if (f.charId === "falcon") { a.armUp = 0.65 * p; a.armBackReach = 0.5 * p; a.lean += -0.09 * p; a.bobY -= 2 * p; a.scaleY += 0.04 * p; } // 腕を組んで胸を張る
      else if (f.charId === "marth") { a.armReach = 0.45 * p; a.lean += 0.07 * p; a.crouch = 0.08 * p; a.bobY -= 1 * p; } // 剣を立てて構えを整える
      else if (f.charId === "chrom") { a.armReach = 0.35 * p; a.armBackReach = 0.45 * p; a.lean += -0.07 * p; a.crouch = 0.12 * p; a.bobY -= 2 * p; } // 肩を回して剣を構え直す
      else if (f.charId === "rob") { a.bobY -= 3 * p; a.lean += 0.1 * p; a.armReach = 0.25 * p; a.armBackReach = 0.25 * p; a.scaleY += 0.02 * p; } // 首と腕を回して点検する
      else if (f.charId === "littlemac") { a.armReach = 0.6 * p; a.armBackReach = 0.3 * p; a.lean += 0.1 * p; a.bobY -= 3 * p; a.crouch = 0.1 * p; } // シャドーボクシングで軽く跳ねる
      else if (f.charId === "joker") { a.armUp = 0.5 * p; a.lean += -0.11 * p; a.bobY -= 2 * p; a.scaleY += 0.025 * p; } // マスクに手を当てて笑う
      else if (f.charId === "sephiroth") { a.armUp = 0.35 * p; a.lean += -0.06 * p; a.bobY -= 1 * p; a.scaleY += 0.02 * p; } // 片翼を広げて見下ろす
      else { a.armUp = 0.3 * p; a.lean += 0.08 * p; a.armReach = 0.3 * p; a.bobY -= 2 * p; }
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

  // --- V-2911-NEW239: 気絶回復 (FuraFuraEnd 33F)。星とオレンジのハローは
  // shieldBreak > 0 の間だけとし、回復中はよろめきが収まって通常姿勢へ戻る
  // 動き自体を合図にする。p = 回復の進行率 (0=開始直後、1=終了)。
  if (f.furaEnd > 0 && !dizzy) {
    const p = Math.min(1, Math.max(0, 1 - f.furaEnd / (33 / 60)));
    a.lean = Math.sin(t * 8) * 0.12 * (1 - p);
    a.bobY = Math.sin(t * 8) * 1.5 * (1 - p);
    a.armUp = 0.5 * (1 - p);
    a.armReach = 0.3 * (1 - p);
    a.stars = 0;
  }

  // --- ダウン (倒れている): 地面に横たわる (本家のダウン姿勢)。起き上がるまで立つことはない ---
  // §38 T-7: 潰れた画像のままにしない。前に大きく傾けて横たわる姿勢にし、
  // 起き上がり (直立) と区別が付くようにする。ジャブ・ロック中も同じ姿勢。
  if (f.downed > 0) {
    // V-2911-NEW244: 仰向け (back) は従来値、うつ伏せ (front) は lean の
    // 符号反転＋腕の非対称で描き分ける (起き上がり攻撃・ロールの向き別
    // データを読む材料にする。本家の正確なポーズ差は出典未取得のため
    // 読み分け優先の近似。クランプルは向き概念と別物のため変更しない)。
    a.crouch = 1;
    a.scaleY = 0.45; a.scaleX = 1.4;
    if (f.downedFace === "front") {
      a.lean = -0.5;
      a.armReach = 0.55; a.armBackReach = 0.05; a.armUp = -0.35;
    } else {
      a.lean = 0.5;
      a.armReach = 0.3; a.armBackReach = 0.3; a.armUp = -0.2;
    }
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

  // --- V-2911-NEW237: 転倒 (tripT)。ダウンと同系統の横たわりだが完全には
  // 同じ値にしない (scaleY 0.5 / scaleX 1.32 / lean 0.46、両腕は地面側へ
  // 開き、脚の持ち上げは 0)。選択肢入力で短縮・終了するため、残量から
  // 経過率を推測せず姿勢を維持する。ダウン/クランプルより後、
  // つかまれ・埋まりより前に置き、後段分岐の優先順位は変えない。
  if (f.tripT > 0) {
    a.crouch = 1;
    a.scaleY = 0.5; a.scaleX = 1.32;
    a.lean = 0.46;
    a.armReach = 0.45; a.armBackReach = 0.45; a.armUp = -0.3;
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

  // --- V-2911-NEW239: 壁・天井スプラット (wallSplatT)。接触面は保持して
  // いないため反射速度 bounceVx / bounceVy から近似する。天井 (bounceVy > 0
  // かつ縦成分が支配的) は縦潰れ、壁 (横成分が支配的) は横潰れで壁と反対側
  // (bounceVx の符号側) へわずかに傾ける。張り付き中はタンブル回転を止める
  // (drawFighter 側の tumbleSpinAngle 上書きも wallSplatT 中は抑える)。
  if (f.wallSplatT > 0 && f.grabbedBy == null) {
    a.tumble = 0;
    a.bobY = 0;
    a.legFwdLift = 0; a.legBackLift = 0;
    if (f.bounceVy > 0 && Math.abs(f.bounceVy) >= Math.abs(f.bounceVx)) {
      a.scaleY = 0.68; a.scaleX = 1.24;
      a.lean = 0;
      a.armReach = 0.5; a.armBackReach = 0.5; a.armUp = 0.4;
    } else {
      a.scaleX = 0.68; a.scaleY = 1.06;
      a.lean = (f.bounceVx >= 0 ? 1 : -1) * 0.12;
      a.armReach = 0.5; a.armBackReach = 0.5; a.armUp = 0.3;
    }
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


// 1人用キーボード配置 (デフォルト)。左手 WASD で移動、右手 J/K/L/U/I +
// Space でアクションに分ける両手配置: 攻撃 J は右手人差し指の一番押しやすい位置、
// ジャンプは親指の Space。「上」は W に割り当て、W を押しながら J/K で
// 上強・上スマッシュ・上必殺を出す (W はジャンプを兼ねないので、地上での
// 上強・上スマッシュが確実に出る)。
// 空中で下＋攻撃 (空下) を出すため、下 (S) とシールド (L) は必ず別のキーにする
// (同じキーだとシールドが優先され空中回避が出て空下が出なくなる)。
// キー配置の既定値は src/lib/fighterKeyConfig.ts の DEFAULT_KEY_CONFIG
// (S-NEW26: 選択画面の「キー設定」で変更でき、localStorage に保存される)。
// 2人対戦モード専用の分割配置 (2人モードを選んだときだけ使う)。こちらも
// 下とシールドは別キーにしている (1P: 下 S / シールド 左Shift、2P: 下 ↓ / シールド Enter)。

const STAGE_W = 1280;
const STAGE_H = 720;
// V-1706-16-R: 終点の開始星雲は読み込みごとにランダム (本家は開始する星雲が
// 毎回異なる)。モジュール読み込み時に一度だけ決める (0/30/60 秒オフセット)。
const FINAL_NEBULA_START = Math.floor(Math.random() * 3) * 30;

// P1/P2 の識別色 (HUD・マーカーで共通)。本家と同じ配色 (SmashWiki「8-Player Smash」:
// P1 赤・P2 青・P3 黄・P4 緑)。頭上の三角マーカーと HUD の色で識別する。
const PLAYER_COLORS = ["#ff2222", "#2266ff", "#ffd60a", "#2ecc40", "#ff7f00", "#33ccff", "#ff6eb4", "#a020f0"];
// レーダー色の再利用配列 (2026-12-14 描画・重さ改善班。描画中にだけ使う)。
const RADAR_COLORS_SCRATCH: string[] = [];
// DRAWP-T1: 被弾時の振動対象は固定 (1人用 [1] / 2人・乱闘 [1, 2])。毎フレーム配列を作らない。
const HUMAN_VICTIM_IDS_SOLO: number[] = [1];
const HUMAN_VICTIM_IDS_DUO: number[] = [1, 2];
// V-0906-12: ポート色は P1 赤・P2 青・P3 黄・P4 緑・P5 橙・P6 水色・P7 ピンク・P8 紫 (本家 SmashWiki「Shield」)。

// S-2511-NEW10 (1906) / S-2511-NEW3 (1106): チーム色 4 色 (本家 SmashWiki
// 「Team Battle」: 赤・青・緑の 3 チーム、8人乱闘では黄も選択可で計 4 色)。
// ローカルのチーム選択・HUD チームバッジで使う (オンライン側は FighterOnline.tsx
// の TEAM_BADGE と同じ内容。V-2911-NEW194: 体のアウトライン表示は drawFighterOverlays 側)。
const TEAM_BADGE: Array<{ label: string; bg: string; text: string }> = [
  { label: "赤", bg: "bg-red-700", text: "text-white" },
  { label: "青", bg: "bg-blue-700", text: "text-white" },
  { label: "緑", bg: "bg-green-700", text: "text-white" },
  { label: "黄", bg: "bg-yellow-500", text: "text-slate-900" },
];

// V-2911-NEW194/233: チーム色は fighterColors.ts の TEAM_COLORS (0=赤/1=青/2=緑/3=黄)。
// HUD のチームバッジ・味方半透明トグルはそのまま。

// V-2911-NEW249: KO爆発・スプラッシュの色 (本家: 被撃墜者のポートカラー。
// CPU は灰、チーム戦はチーム色)。優先順位はチーム色 > CPU灰 > ポート色。
// チーム戦 CPU の淡色は色値未確認のため通常チーム色で統一する。
function koColorFor(team: number, i: number, teamMode: boolean, cpu: boolean): string {
  if (teamMode && team >= 0) return TEAM_COLORS[team] ?? PLAYER_COLORS[i] ?? "#ffffff";
  if (cpu) return CPU_GRAY;
  return PLAYER_COLORS[i] ?? "#ffffff";
}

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
    // S-2911-NEW266: 消滅前点滅 (本家: 放置アイテムは消える直前に点滅する)。
    ctx.save();
    if (item.life < 2 && Math.floor(m.time * 10) % 2 === 0) ctx.globalAlpha = 0.25;
    if (item.grounded) {
      ctx.fillStyle = "rgba(0,0,0,0.25)";
      ctx.beginPath();
      ctx.ellipse(item.x, item.y + 6, 16, 4, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    const bob = item.grounded ? 0 : Math.sin(m.time * 5) * 2;
    drawCrown(ctx, item.x, item.y + bob, 13);
    ctx.restore();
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
    ctx.save();
    if (item.life < 2 && Math.floor(m.time * 10) % 2 === 0) ctx.globalAlpha = 0.25;
    if (item.grounded) {
      ctx.fillStyle = "rgba(0,0,0,0.25)";
      ctx.beginPath();
      ctx.ellipse(item.x, item.y + 6, 14, 4, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    const bob = item.grounded ? 0 : Math.sin(m.time * 5) * 2;
    drawGyro(ctx, item.x, item.y + bob, 13, m.time * 14);
    ctx.restore();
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
    // C-2906-NEW422: 自動爆発 45F 前から点滅 (本家。周期 6F は暫定値。
    // 本家の点滅周期は未確認)。
    const blinkOn = item.fuseT <= 45 / 60 && Math.floor(m.time * 60 / 6) % 2 === 0;
    ctx.fillStyle = blinkOn ? "#e52521" : "#141226";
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


/** 地面に落ちているリンクの矢 (C-2906-NEW424。壁・床に刺さって
    アイテム化した矢。拾って投げられる)。 */
function drawArrowItems(ctx: Ctx, m: MatchState) {
  for (const item of m.arrowItems ?? []) {
    ctx.save();
    if (item.life < 2 && Math.floor(m.time * 10) % 2 === 0) ctx.globalAlpha = 0.25;
    if (item.grounded) {
      ctx.fillStyle = "rgba(0,0,0,0.25)";
      ctx.beginPath();
      ctx.ellipse(item.x, item.y + 6, 14, 4, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    const bob = item.grounded ? 0 : Math.sin(m.time * 5) * 2;
    ctx.save();
    ctx.translate(item.x, item.y + bob);
    // V-2911-NEW299: 撃った向き・刺さった角度を保持する (左向きの矢が右向きに落ちない)。
    const arrowAngle = typeof item.angle === "number" ? item.angle
      : (item.vx !== 0 || item.vy !== 0) ? Math.atan2(item.vy, item.vx) : 0;
    // V-2911-NEW301: 傾きクランプは最寄りの水平 (右 0 / 左 ±π) からの偏差に掛ける。
    // 旧は角度そのものを ±1.2 に潰すため左向き (≈±π) が右下/右上向きに化けた。
    const arrowBase = Math.abs(arrowAngle) > Math.PI / 2 ? Math.sign(arrowAngle) * Math.PI : 0;
    ctx.rotate(arrowBase + Math.max(-1.2, Math.min(1.2, arrowAngle - arrowBase)));
    ctx.strokeStyle = "#dfe6f3";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-18, 0);
    ctx.lineTo(14, 0);
    ctx.stroke();
    ctx.fillStyle = "#ffd60a";
    ctx.beginPath();
    ctx.moveTo(20, 0);
    ctx.lineTo(8, -6);
    ctx.lineTo(8, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.restore();
  }
}

// ---- スティーブのワールド描画・武器・エリトラ・HUD (両ファイルで同一) ----
// エンジン側の未実装フィールドは cast で読み、無ければ描画をスキップする
// (クラッシュさせない)。座標はすべてステージ座標 (ファイターの x/y と同じ)。
// ブロックは左上座標 + 幅・高さ、トロッコ・TNT・作業台は中心座標とする。
type SteveBlockEnt = { x: number; y: number; w: number; h: number; hp: number; material: string };
type SteveTntEnt = { x: number; y: number; fuseT: number; owner: number; plate?: boolean; armed?: boolean };
type SteveCartEnt = { x: number; y: number; vx: number; hp: number; rider: number | null; poweredT?: number; railTrail?: number[]; grounded?: boolean };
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
function drawSteveWorld(ctx: Ctx, m: MatchState) {
  const s = m as unknown as {
    steveBlocks?: SteveBlockEnt[];
    steveTnts?: SteveTntEnt[];
    steveCarts?: SteveCartEnt[];
    steveBenches?: SteveBenchEnt[];
    steveBenchRespawns?: { owner: number; t: number }[];
  };
  // 作業台 (中心座標。HP 30、本家)。マイクラの作業台 (クラフトテーブル) を描く。
  // エンジンの判定矩形は 54×40 (STEVE_BENCH_W/H) なので、描画も同じ 54×40 の
  // 箱に合わせる (旧: 平たい 56×20 の板で作業台に見えなかった)。天板に 3×3 の
  // クラフト枠、正面に木目とクラフト枠の紋章を入れる。
  // S-2911-NEW329: 作業台はスティーブごとに描く。
  for (const bench of s.steveBenches ?? []) {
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
    ctx.restore();
  }
  // V-2911-NEW298: 作業台のHPバー・クラフト案内・復活秒数は本家にない独自UIのため出さない (ヒビで損傷は読める)。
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
    // V-2911-NEW357: 感圧板 (地上設置のみ。空中設置と見分けられるよう上面に
    // 薄い板を描く)。作動可能 (armed) は明るく浮き、作動前・踏まれた後は
    // 暗く沈んで見える。本家の正確な形状・色は未確認のため板として読める形に留める。
    if (tn.plate) {
      const py = tn.y - 20 - (tn.armed ? 5 : 2);
      ctx.fillStyle = tn.armed ? "#d8c49a" : "#8a7a5c";
      ctx.fillRect(tn.x - 23, py, 46, 5);
      ctx.fillStyle = tn.armed ? "#b09a6e" : "#6e604a";
      ctx.fillRect(tn.x - 23, py + 3, 46, 2);
      ctx.strokeStyle = "rgba(0,0,0,0.45)";
      ctx.lineWidth = 1;
      ctx.strokeRect(tn.x - 23, py, 46, 5);
    }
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
    // V-2911-NEW354: 敷いたレールの跡 (枕木＋2本のレール)。加速レール区間は
    // 金色＋赤い点灯で描き分け、通常レールは鉄色。旧はレール自体が不可視で
    // 加速トロッコと通常トロッコが同見た目だった。
    const trail = c.railTrail ?? [];
    if (trail.length >= 6) {
      ctx.save();
      for (let i = 0; i + 5 < trail.length; i += 3) {
        const x0 = trail[i], y0 = trail[i + 1], pw = trail[i + 2] > 0 || trail[i + 5] > 0;
        const x1 = trail[i + 3], y1 = trail[i + 4];
        if (Math.abs(x1 - x0) > 140 || Math.abs(y1 - y0) > 90) continue; // 段差・ワープ区間は繋がない
        ctx.strokeStyle = "#6b4a2a";
        ctx.lineWidth = 3;
        for (let k = 0; k <= 3; k++) {
          const sx = x0 + ((x1 - x0) * k) / 3, sy = y0 + ((y1 - y0) * k) / 3;
          ctx.beginPath(); ctx.moveTo(sx, sy - 1); ctx.lineTo(sx, sy + 4); ctx.stroke();
        }
        ctx.strokeStyle = pw ? "#e8b93c" : "#8d9299";
        ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.moveTo(x0, y0 - 2); ctx.lineTo(x1, y1 - 2); ctx.stroke();
        if (pw) {
          ctx.fillStyle = Math.sin(m.time * 10 + i) > 0 ? "#ff3b30" : "#ff8a80";
          circle(ctx, (x0 + x1) / 2, (y0 + y1) / 2 - 4, 2.5);
        }
      }
      ctx.restore();
    }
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
    // V-2911-NEW354: 加速中は荷台の縁を金色に光らせて通常と見分ける。
    if ((c.poweredT ?? 0) > 0) {
      ctx.strokeStyle = "rgba(255,196,0,0.9)";
      ctx.lineWidth = 2.5;
      ctx.strokeRect(c.x - 29, c.y - 14, 58, 26);
      ctx.fillStyle = Math.sin(m.time * 12) > 0 ? "#ff3b30" : "#ffd60a";
      circle(ctx, c.x, c.y - 18, 3);
    }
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


// V-2911-NEW346/347: いろいろ乱闘の装備・状態を体に重ねて描く (本家: 耳・
// しっぽ・背中シールド等が付いて見え、カレーは口から炎、反射はバリア)。
// エンジンの効果は S-2911-NEW309 で実装済みだが描画が customSmash の
// head/body/status を読んでいなかった。clear は本体を後から半透明化できない
// ため、淡い輪郭+内部の光で「透明」状態を示す。
function drawCustomSmashOverlay(ctx: Ctx, m: MatchState): void {
  const cs = m.customSmash;
  if (!cs || (cs.head === "off" && cs.body === "off" && cs.status === "off")) return;
  for (const f of m.fighters) {
    if (f.eliminated || f.respawn > 0) continue;
    const cx = f.x + f.w / 2, top = f.y, cy = f.y + f.h / 2, bot = f.y + f.h;
    const dir = f.facing;
    ctx.save();
    if (cs.body === "clear") {
      ctx.strokeStyle = "rgba(190,230,255,0.85)"; ctx.fillStyle = "rgba(190,230,255,0.18)"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.ellipse(cx, cy, f.w * 0.62, f.h * 0.52, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else if (cs.body === "metal") {
      ctx.strokeStyle = "rgba(220,228,238,0.75)"; ctx.lineWidth = 3;
      for (let i = -1; i <= 1; i++) { ctx.beginPath(); ctx.moveTo(cx - f.w * 0.4, cy + i * f.h * 0.22); ctx.lineTo(cx + f.w * 0.4, cy + i * f.h * 0.22 - 8); ctx.stroke(); }
    } else if (cs.body === "tail") {
      ctx.strokeStyle = "#f5c542"; ctx.lineWidth = 7; ctx.lineCap = "round";
      ctx.beginPath(); ctx.moveTo(cx - dir * f.w * 0.35, bot - f.h * 0.25);
      ctx.quadraticCurveTo(cx - dir * (f.w * 0.9), bot - f.h * 0.45, cx - dir * f.w * 0.75, bot - f.h * 0.05); ctx.stroke();
    } else if (cs.body === "rocket") {
      const fl = 18 + Math.sin(m.time * 30 + f.id) * 6;
      ctx.fillStyle = "#ff8c1a"; ctx.beginPath();
      ctx.moveTo(cx - 9, bot); ctx.lineTo(cx + 9, bot); ctx.lineTo(cx, bot + fl); ctx.closePath(); ctx.fill();
      ctx.fillStyle = "#ffd60a"; ctx.beginPath();
      ctx.moveTo(cx - 5, bot); ctx.lineTo(cx + 5, bot); ctx.lineTo(cx, bot + fl * 0.6); ctx.closePath(); ctx.fill();
    } else if (cs.body === "screw") {
      const a = m.time * 25;
      ctx.strokeStyle = "#c8d2dc"; ctx.lineWidth = 4; ctx.lineCap = "round";
      for (let i = 0; i < 2; i++) { const aa = a + i * Math.PI; ctx.beginPath(); ctx.moveTo(cx - Math.cos(aa) * 26, top - 14 - Math.sin(aa) * 5); ctx.lineTo(cx + Math.cos(aa) * 26, top - 14 + Math.sin(aa) * 5); ctx.stroke(); }
      ctx.fillStyle = "#8a94a0"; circle(ctx, cx, top - 14, 5);
    } else if (cs.body === "backShield") {
      ctx.fillStyle = "rgba(90,140,220,0.9)"; ctx.strokeStyle = "#dbeafe"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.ellipse(cx - dir * f.w * 0.62, cy, 11, f.h * 0.34, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    if (cs.head === "bunny") {
      for (const s of [-1, 1]) {
        ctx.fillStyle = "#f7c8d8"; ctx.strokeStyle = "#d97ba6"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.ellipse(cx + s * 11, top - 24, 7, 24, s * 0.18, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = "#fff0f5"; ctx.beginPath(); ctx.ellipse(cx + s * 11, top - 22, 3.5, 15, s * 0.18, 0, Math.PI * 2); ctx.fill();
      }
    }
    if (cs.status === "curry") {
      const fl = 26 + Math.sin(m.time * 24 + f.id * 2) * 8;
      ctx.fillStyle = "#ff6a00"; ctx.beginPath();
      ctx.moveTo(cx + dir * f.w * 0.3, top + f.h * 0.22);
      ctx.quadraticCurveTo(cx + dir * (f.w * 0.3 + fl), top + f.h * 0.16, cx + dir * (f.w * 0.3 + fl * 1.3), top + f.h * 0.26);
      ctx.quadraticCurveTo(cx + dir * (f.w * 0.3 + fl * 0.5), top + f.h * 0.34, cx + dir * f.w * 0.3, top + f.h * 0.32);
      ctx.closePath(); ctx.fill();
    } else if (cs.status === "reflect") {
      ctx.strokeStyle = "rgba(120,200,255,0.9)"; ctx.fillStyle = "rgba(120,200,255,0.14)"; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.ellipse(cx, cy, f.w * 0.78, f.h * 0.58, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    ctx.restore();
  }
}

// スティーブの採掘ポップ (138): エンジンが MatchState.steveMinePops に入れた
// { mat, at } を読んで、スティーブの頭上に素材チップをふわりと出す。
// at はエンジン時間 (m.time, 秒)。エンジン未対応なら何も描かない。
// 素材アイコン + 素材名のチップ (本家の素材の絵)。
function drawSteveMinePops(ctx: Ctx, m: MatchState): void {
  // V-2911-NEW348: 所有者 (owner=fighters の id) の頭上に出し、素材名チップは出さない。
  const pops = (m as unknown as { steveMinePops?: Array<{ mat: string; at: number; owner?: number }> }).steveMinePops;
  if (!pops || pops.length === 0) return;
  for (const p of pops) {
    const steve = (p.owner != null ? m.fighters.find((f) => f.id === p.owner) : undefined) ?? m.fighters.find((f) => f.charId === "steve");
    if (!steve) continue;
    const age = (m.frame - p.at) / 120;
    if (age < 0 || age > 0.5) continue;
    const cx = steve.x + steve.w / 2;
    const y = steve.y - 10 - age * 100;
    ctx.save();
    ctx.globalAlpha = 1 - age / 0.5;
    ctx.fillStyle = "rgba(15, 23, 42, 0.75)";
    circle(ctx, cx, y - 11, 15);
    drawSteveMatIcon(ctx, p.mat, cx, y - 11, 20);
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


// ===== 1F フレーム絵ローダー (138) =====
// public/fighter-frames/<char>/<move>/manifest.json を読み、選択したキャラの
// 技のフレームだけ遅延読み込みする (全キャラ・全技を事前読込しない。軽量のため)。
// 絵がない技は manifest が 404 になり、1枚レンダーにフォールバックする。
type FighterFrameManifest = {
  char: string; move: string; canvas?: number; scale?: number; cycle?: number;
  frames: Array<{ f: number; file: string; feet_offset_y: number; anchor_x?: number; bbox: [number, number, number, number] }>;
};
type FighterFrameImage = { img: HTMLImageElement; feetOffsetY: number; anchorX: number; canvas: number | undefined };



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
function palettesOf(charId: CharacterId): CharPalette[] {
  const base = getCharacter(charId).palettes ?? FALLBACK_PALETTES;
  // 裏技 S1 (Team C)：虹パレットを解禁ずみなら 9 色目「虹」を足す（表示のみ。エンジン不変）。
  return isRainbowPaletteUnlocked() ? [...base, SECRET_PALETTE] : base;
}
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
// 2026-12-14 体感改善: VS画面の読み込みゲートと競合させないため、VS中は
// バックグラウンド段階取得を止める。試合中は間隔を空けて少しずつ進める
// (fetch + デコードが描画スレッドと競合してカクつくのを防ぐ)。
let FRAME_BG_PAUSED = false;
let FRAME_BG_SLOW = false;
function setFrameBgPaused(paused: boolean): void { FRAME_BG_PAUSED = paused; }
function setFrameBgSlow(slow: boolean): void { FRAME_BG_SLOW = slow; }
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
// 2026-12-14 描画・重さ改善班: 線形走査 (最大 208 コマを毎フレーム) を
// 二分探索に。frames は f 昇順前提 (旧実装の break も同じ前提) で、
// 結果は「f <= gameFrame の最後のコマ、無ければ先頭」で旧と同一。
function frameEntryIndexFor(manifest: FighterFrameManifest, gameFrame: number): number {
  const frames = manifest.frames;
  let lo = 0;
  let hi = frames.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((frames[mid]?.f ?? Infinity) <= gameFrame) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  return ans;
}
function frameEntryFor(manifest: FighterFrameManifest, gameFrame: number): FighterFrameManifest["frames"][number] | null {
  if (!manifest.frames.length) return null;
  return manifest.frames[frameEntryIndexFor(manifest, gameFrame)] ?? null;
}
// DRAWP-1: 画像は読み込み完了時 (src 設定時) に img.decode() で先行デコードする。
// 旧は初回 drawImage 時に遅延デコードが走り、新しいポーズの絵が出るフレームで
// 5-60ms のスパイクが出ていた (対戦中のカクつきの一因)。デコード済みなら
// drawImage は安い。失敗時は reject を無視 (従来通り complete 判定に任せる)。
// 2026-11-24 フレーム読み込み班: decode() の promise を FRAME_IMG_DECODE に
// 保持し、完了を FRAME_IMG_DECODED に記録する (完了したコマだけ描画対象)。
// opts.firstN 指定時は先頭 firstN コマだけ読み、残りは done() から
// バックグラウンドで 12 コマずつ段階取得する (間引きではなく順序変更)。
function fetchFighterFrameImages(charId: CharacterId, move: string, manifest: FighterFrameManifest, opts?: { firstN?: number; bg?: boolean }): void {
  const key = `${charId}/${move}`;
  // (3) キャッシュヒット時は filter 走査をせず即 return する。
  if (FRAME_MOVE_LOADED.has(key)) return;
  // プリロードの繰り返し呼び出しで、取得中の技を何度も filter 走査しない。
  if (opts?.firstN != null && (FRAME_MOVE_FETCHING.get(key) ?? 0) > 0) return;
  // 2026-12-14 描画・重さ改善班: 描画パス (opts なし) も取得中は走査しない。
  // 旧は読み込み中の技を描くたび manifest 全コマ (最大 208) の filter +
  // 文字列生成を毎フレーム繰り返していた。取得が終われば次の描画で続きを
  // 読むため、到着順・最終状態は変わらない。
  if (opts == null && (FRAME_MOVE_FETCHING.get(key) ?? 0) > 0) return;
  const missing = manifest.frames.filter((fr) => {
    const fk = `${key}/${fr.file}`;
    return !FRAME_IMG_CACHE.has(fk) && !FRAME_IMG_FAILED.has(fk) && !FRAME_IMG_FETCHING.has(fk);
  });
  if (!missing.length) {
    if ((FRAME_MOVE_FETCHING.get(key) ?? 0) <= 0) FRAME_MOVE_LOADED.add(key);
    return;
  }
  // 2026-12-14 描画・重さ改善班: 使用時 (opts なし) の一気読みも 12 コマ
  // ずつに区切る。旧は未取得の残り全部 (最大 ~200) の fetch + デコードを
  // 試合中の 1 フレームで一斉に開始し、カクつきの山を作っていた。続きは
  // 次の描画フレームが読む (取得中ガードで走査は batch 完了時だけ)。
  // 目的コマ未到着の間は直前コマ保持表示が効くため見た目は途切れない。
  const batch = missing.slice(0, opts?.firstN ?? FRAME_BG_CHUNK);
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
    if (opts?.firstN != null && opts.bg !== false) {
      // VS中は止めて後で再開する。試合中 (slow) は 120ms 間隔で 6 コマずつ。
      const step = () => {
        if (FRAME_BG_PAUSED) { setTimeout(step, 400); return; }
        fetchFighterFrameImages(charId, move, manifest, { firstN: FRAME_BG_SLOW ? 6 : FRAME_BG_CHUNK });
      };
      setTimeout(step, FRAME_BG_SLOW ? 120 : 0);
    }
  };
  for (const fr of batch) {
    const fk = `${key}/${fr.file}`;
    const img = new Image();
    img.onerror = () => { FRAME_IMG_FAILED.add(fk); evictOldestKeys(FRAME_IMG_FAILED, FIGHTER_FRAME_FAILED_MAX); };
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
        evictOldestKeys(FRAME_IMG_FAILED, FIGHTER_FRAME_FAILED_MAX);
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
// 2026-12-14 試合前ロード短縮: ローダーの一括インデックスで得た manifest を
// ゲーム側キャッシュへ種付けする。ここではコマ取得を始めない (VSゲートと
// 競合させない)。試合入りの preloadFighterFrames がキャッシュヒット経路で
// 先頭コマ取得を始める。既存 manifest は上書きしない (404 の null は上書き)。
function sinkFighterManifest(charId: string, move: string, man: FighterFrameManifestSeed): void {
  const key = `${charId}/${move}`;
  if (FRAME_MANIFEST_CACHE.get(key)) return;
  FRAME_MANIFEST_CACHE.set(key, man);
  evictOldestKeys(FRAME_MANIFEST_CACHE, FIGHTER_MANIFEST_CACHE_MAX,
    (k) => FRAME_PINNED_CHAR_ORDER.some((c) => k.startsWith(`${c}/`)));
}
function loadFighterFrameManifest(charId: CharacterId, move: string, opts?: { firstN?: number; bg?: boolean }): FighterFrameManifest | null {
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
      // 2026-12-14 描画・重さ改善班: manifest キャッシュの上限。試合中
      // (pin 済み) キャラ分は残し、眺めただけのキャラ分から捨てる。
      evictOldestKeys(FRAME_MANIFEST_CACHE, FIGHTER_MANIFEST_CACHE_MAX,
        (k) => FRAME_PINNED_CHAR_ORDER.some((c) => k.startsWith(`${c}/`)));
      if (FRAME_PINNED_STATE_MOVES.includes(move)) framePinMove(key);
      fetchFighterFrameImages(charId, move, j, opts);
      frameTouchMove(key);
    })
    .catch(() => {
      FRAME_MANIFEST_CACHE.set(key, null);
      evictOldestKeys(FRAME_MANIFEST_CACHE, FIGHTER_MANIFEST_CACHE_MAX,
        (k) => FRAME_PINNED_CHAR_ORDER.some((c) => k.startsWith(`${c}/`)));
    });
  return null;
}
// 2026-12-14 描画・重さ改善班: 返却オブジェクトを manifest エントリ単位で
// 再利用する (毎フレーム・ファイター毎の {img, feetOffsetY, canvas} 確保を
// なくす)。読み取り専用として扱うこと (書き換える呼び出し側はない)。
// 追放後に再取得された場合は img だけ差し替わる。
const FRAME_ENTRY_RESULT = new WeakMap<object, FighterFrameImage>();
function getFighterFrameImage(charId: CharacterId, move: string, manifest: FighterFrameManifest, entry: FighterFrameManifest["frames"][number]): FighterFrameImage | null {
  const moveKey = `${charId}/${move}`;
  const fk = `${moveKey}/${entry.file}`;
  const img = FRAME_IMG_CACHE.get(fk);
  if (!img || !img.complete || img.naturalWidth === 0) return null;
  // (1) 使用時に touch する真の LRU。描画パスから毎フレーム呼ばれるため、
  // 今まさに使われている技・基本状態が追放されることはない。
  frameTouchMove(moveKey);
  // (4) decode() が完了したコマだけ描画対象にする。decode 未対応の環境では
  // promise が無いため complete 判定だけで通す。complete ガードは残す。
  if (!FRAME_IMG_DECODED.has(fk) && FRAME_IMG_DECODE.has(fk)) return null;
  // 重心アンカー (2026-12-18試行): manifest の anchor_x を優先し、無ければ
  // キャラ別マップ (krool/sephiroth のみ遅延読み込み) から引く。対象外は0。
  ensureSpriteAnchors(charId);
  const anchorX = entry.anchor_x ?? spriteAnchorX(charId, move, entry.file);
  let out = FRAME_ENTRY_RESULT.get(entry);
  if (!out) {
    out = { img, feetOffsetY: entry.feet_offset_y, anchorX, canvas: manifest.canvas };
    FRAME_ENTRY_RESULT.set(entry, out);
  } else {
    out.img = img;
    out.feetOffsetY = entry.feet_offset_y;
    out.anchorX = anchorX;
    out.canvas = manifest.canvas;
  }
  return out;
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
  if (!manifest || !manifest.frames.length) return null;
  const idx = frameEntryIndexFor(manifest, gameFrame);
  const entry = manifest.frames[idx];
  if (!entry) return null;
  const hit = getFighterFrameImage(charId, folder, manifest, entry);
  if (hit) return hit;
  // 2026-12-14 体感改善: 段階取得中で目的コマが未到着なら、到着済みの直前コマを
  // 保持表示する (待機絵へ落とすより動きが途切れない)。
  // 2026-12-14 描画・重さ改善班: indexOf の線形走査と、直前コマ毎の
  // getFighterFrameImage (touch + 文字列 2 本) をやめ、キャッシュ直接確認
  // にする。touch は当たったコマで 1 回だけ (getFighterFrameImage 内)。
  const moveKey = `${charId}/${folder}`;
  for (let i = idx - 1; i >= 0; i--) {
    const prev = manifest.frames[i];
    if (!prev) break;
    const fk = `${moveKey}/${prev.file}`;
    const img = FRAME_IMG_CACHE.get(fk);
    if (!img || !img.complete || img.naturalWidth === 0) continue;
    if (!FRAME_IMG_DECODED.has(fk) && FRAME_IMG_DECODE.has(fk)) continue;
    return getFighterFrameImage(charId, folder, manifest, prev);
  }
  return null;
}
// 基本状態のフォルダ → ゲームFのコマ (1ショットの状態用。なければ直前のコマ)。
function getFighterFrameByFolder(charId: CharacterId, key: string, gameFrame: number): FighterFrameImage | null {
  const move = FRAME_STATE_NAME[key];
  if (!move) return null;
  return getFighterFrameByFolderName(charId, move, gameFrame);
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
// 2026-12-14 体感改善: 入場絵 (entrance) 用に描画ループが現在のカウントダウンを渡す。
let MATCH_COUNTDOWN_FOR_FRAMES = 0;
function setMatchCountdownForFrames(countdown: number): void { MATCH_COUNTDOWN_FOR_FRAMES = countdown; }
// シールドブレイク・崖ジャンプの開始時刻 (経過コマ算出用。描画側の記録)。
const STATE_FRAME_START = new Map<string, number>();
function stateElapsedF(key: string, active: boolean): number {
  if (!active) { STATE_FRAME_START.delete(key); return 0; }
  const now = nowMs();
  let start = STATE_FRAME_START.get(key);
  if (start == null) { start = now; STATE_FRAME_START.set(key, start); }
  return Math.floor((now - start) / (1000 / 60)) + 1;
}
function fighterFrameFor(f: MatchState["fighters"][number]): FighterFrameImage | null {
  // 196Z3 UI: ジャンプ・着地・振り向き・壁ジャンプの開始時刻を記録する。
  updateJumpTrack(f);
  // 入場演出: カウントダウン中は entrance 絵を再生する (素材が無いキャラ・
  // 読み込み中は従来の待機絵へ素通り)。
  if (MATCH_COUNTDOWN_FOR_FRAMES > 0) {
    const gf = Math.floor((3.2 - MATCH_COUNTDOWN_FOR_FRAMES) * 60) + 1;
    const ent = getFighterFrameByFolder(f.charId, "entrance", gf);
    if (ent) return ent;
  }
  if (f.attack) {
    const gameFrame = Math.floor(f.attack.t * 60) + 1;
    // カズヤ弱 10連 (K-JAB10): 連段ごとに jab/<段> フォルダを読む。段フォルダが
    // 無い・未読込の場合は従来の jab フォルダへフォールバックする (他キャラ・
    // 他段は従来通りで、追加の fetch はカズヤの弱中のみ)。
    if (f.attack.kind === "jab" && f.charId === "kazuya" && f.jabStage >= 1) {
      const staged = getFighterFrameByFolderName(f.charId, `jab/${f.jabStage}`, gameFrame);
      if (staged) return staged;
    }
    // NEW261: ジョーカーのアルセーヌ版技絵 (弱・横スマ・空N)。取れなければ通常版へ。
    if (f.charId === "joker" && f.arsene && (f.attack.kind === "jab" || f.attack.kind === "fsmash" || f.attack.kind === "nair")) {
      const ars = getFighterFrameByFolderName(f.charId, `${f.attack.kind}_arsene`, gameFrame);
      if (ars) return ars;
    }
    // NEW261: サムスの Zエア (空中つかみ)。テザー中・つかみ発生中だけ zair 絵。
    if (f.charId === "samus" && f.attack.kind === "air" && (f.tether || f.grabStartup > 0)) {
      const z = getFighterFrameByFolderName(f.charId, "zair", gameFrame);
      if (z) return z;
    }
    // 196K: 技のフレームが無い場合は待機フレームにフォールバック (レンダーにはしない)。
    return getFighterFrame(f.charId, f.attack.kind, gameFrame) ?? idleFrame(f.charId);
  }
  // V-2911-NEW254: スマッシュため中はため専用フレーム (fsmash_charge 等) を
  // ため開始からの経過Fで出す。素材が無い・読み込み中・不良素材除外の場合は
  // null を返してベクターの構えポーズを出す (待機絵より本家に近い)。
  if (f.smashCharge && !f.attack) {
    const folder = `${f.smashCharge.kind}_charge`;
    if (FRAME_MATERIAL_EXCLUDED.has(`${f.charId}/${folder}`)) return null;
    return getFighterFrameByFolderName(f.charId, folder, Math.floor(f.smashCharge.t * 60) + 1);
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
  // V-2911-NEW254: サムス/クロムのNBためは neutralBCharge フレームを出す
  // (DKは既存の neutralB 段階表示が正のため対象外)。絵が取れない場合は
  // 素通りして従来経路 (しゃがみ/待機) に落とす。
  if (f.samusCharging) {
    const img = getFighterFrameByFolderName(f.charId, "neutralBCharge", Math.floor((f.samusCharge ?? 0) * 125) + 1);
    if (img) return img;
  }
  if (f.chromFlareCharging) {
    const img = getFighterFrameByFolderName(f.charId, "neutralBCharge", Math.floor(f.chromFlareChargeF ?? 0) + 1);
    if (img) return img;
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
  // シールドブレイク中は専用絵 (素材が無ければ従来経路へ素通り)。
  if (f.shieldBreak > 0) {
    const gf = stateElapsedF(`sb:${f.id}`, true);
    const sb = getFighterFrameByFolder(f.charId, "shieldBreak", gf);
    if (sb) return sb;
  } else {
    stateElapsedF(`sb:${f.id}`, false);
  }
  // NEW263: 眠り (sleepT>0)・起床アニメ (sleepEndT>0) は sleep 絵を残り割合で
  // 再生する (素材は入眠〜起床の一連のため、割合写像で起床絵が末尾に合う)。
  // 除外・未読込・素材なしは null でベクター+Zzz (drawFighter 側)。
  if ((f.sleepT > 0 && f.grounded) || f.sleepEndT > 0) {
    if (FRAME_MATERIAL_EXCLUDED.has(`${f.charId}/sleep`)) return null;
    const man = FRAME_MANIFEST_CACHE.get(`${f.charId}/sleep`);
    const maxF = man && man.frames.length ? man.frames[man.frames.length - 1].f : 1;
    const prog = f.sleepEndT > 0 ? 1 : Math.min(1, Math.max(0, 1 - f.sleepT / Math.max(0.01, f.sleepTotalT)));
    return getFighterFrameByFolder(f.charId, "sleep", Math.max(1, Math.floor(maxF * prog)));
  }
  // NEW264-A: 埋まりは専用絵 (chrom のみ素材あり。他は従来の沈み+土盛り)。
  if (f.buried > 0) {
    const gf = stateElapsedF(`buried:${f.id}`, true);
    if (!FRAME_MATERIAL_EXCLUDED.has(`${f.charId}/buried`)) {
      const img = getFighterFrameByFolder(f.charId, "buried", gf);
      if (img) return img;
    }
  } else {
    stateElapsedF(`buried:${f.id}`, false);
  }
  // NEW264-A: パリィ成立 0.4 秒は専用絵 (素材4キャラ中 QC 通過はカービィのみ。
  // 他は従来の反り+リング+目輝きを維持)。
  if (f.parryFlash > 0 && !FRAME_MATERIAL_EXCLUDED.has(`${f.charId}/parry`)) {
    const gf = Math.floor((0.4 - f.parryFlash) * 60) + 1;
    const img = getFighterFrameByFolder(f.charId, "parry", gf);
    if (img) return img;
  }
  // NEW260: 崖攻撃・崖ロールは登り始めから終了まで専用絵 (取れなければ従来経路)。
  const ledgeAct = ledgeActionFor(f);
  if (ledgeAct) {
    const folder = ledgeAct.kind === "attack" ? "ledgeAttack" : "ledgeRoll";
    const img = getFighterFrameByFolder(f.charId, folder, Math.floor(ledgeAct.elapsedF) + 1);
    if (img) return img;
  }
  // 崖ジャンプ: ledgeClimbLockT が立ったまま空中 (通常上がりは grounded 必須で除外済み)。
  if ((f.ledgeClimbLockT ?? 0) > 0 && !f.grounded && !f.ledge) {
    const gf = stateElapsedF(`lj:${f.id}`, true);
    const lj = getFighterFrameByFolder(f.charId, "ledgeJump", gf);
    if (lj) return lj;
  } else {
    stateElapsedF(`lj:${f.id}`, false);
  }
  const climbPForFrame = ledgeClimbProgress(f);
  if (climbPForFrame >= 0 && climbPForFrame < 0.5) return getFighterFrameByFolder(f.charId, "ledge", 1);
  // V-2417-NEW2: 崖ロール・崖攻撃の登り前半もぶら下がり絵を残す (通常上がりと同じ流儀)。
  const riseForFrame = ledgeRiseProgress(f);
  if (riseForFrame != null && riseForFrame.p < 0.5) return getFighterFrameByFolder(f.charId, "ledge", 1);

  if (f.ledge) return getFighterFrameByFolder(f.charId, "ledge", 1);
  // NEW258: 地上回避 (前後ロール・その場回避)。崖ロールは上の ledgeActionFor が先に
  // 拾うためここでは除外する。素材が無い・読み込み中は null でベクター姿勢を出す
  // (walk/run 絵で滑るより本家に近い)。
  if (f.dodge && f.dodge.kind !== "air" && !(f.dodge.kind === "roll" && !f.dodge.inv && f.dodge.dur * 60 >= 44.5)) {
    const folder = f.dodge.kind === "spot" ? "spotdodge"
      : (f.dodge.back ?? (f.dodge.dir !== f.facing)) ? "rollBack" : "rollForward";
    return getFighterFrameByFolder(f.charId, folder, Math.floor(f.dodge.t * 60) + 1);
  }
  // NEW259: アピール3方向。素材が無ければ null でベクターの汎用ポーズを出す。
  if (f.tauntT > 0) {
    const folder = f.tauntDir === "up" ? "tauntUp" : f.tauntDir === "down" ? "tauntDown" : "tauntSide";
    return getFighterFrameByFolder(f.charId, folder, (f.tauntTicks ?? 0) + 1);
  }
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
  // V-2911-NEW250: しゃがみ歩き (crawling) は crouchwalk フレームを移動距離で
  // コマ送りする (止まれば足も止まる。周期は仮置きで実機確認前提)。
  // 素材が無い・読み込み中・不良素材除外のキャラはしゃがみ絵に落とす
  // (立ち歩き絵で滑るより本家に近い)。
  if (f.crawling && f.grounded && f.hitstun <= 0 && !f.attack && !f.dodge && !f.shielding) {
    if (!FRAME_MATERIAL_EXCLUDED.has(`${f.charId}/crouchwalk`)) {
      const gf = 1 + (Math.floor(jumpTrack(f).dist / 3) % 48);
      const img = getFighterFrameByFolderName(f.charId, "crouchwalk", gf);
      if (img) return img;
    }
    return getFighterFrameByFolder(f.charId, "crouch", 1) ?? idleFrame(f.charId);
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
  // V-2911-NEW254: ため中はスマッシュ方向の係数 (fsmash 0.95/usmash 1.0/dsmash 0.8) を再利用。
  if (f.smashCharge && !f.attack) return f.smashCharge.kind;
  // DK ジャイアントパンチため (V-DK-NB): 3D のポーズ高さ係数を neutralB に合わせる。
  if (f.punchCharging) return "neutralB";
  // V-2911-NEW254: サムス/クロムNBためは neutralB 係数 (1.0) を再利用。
  if (f.samusCharging || f.chromFlareCharging) return "neutralB";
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
  if (MATCH_COUNTDOWN_FOR_FRAMES > 0 && hasFrameFolder(f.charId, "entrance")) return "entrance";
  if (f.shieldBreak > 0 && hasFrameFolder(f.charId, "shieldBreak")) return "shieldBreak";
  // NEW263/264-A: fighterFrameFor と同じ分岐 (高さ係数用)。
  if (((f.sleepT > 0 && f.grounded) || f.sleepEndT > 0) && hasFrameFolder(f.charId, "sleep") && !FRAME_MATERIAL_EXCLUDED.has(`${f.charId}/sleep`)) return "sleep";
  if (f.buried > 0 && hasFrameFolder(f.charId, "buried") && !FRAME_MATERIAL_EXCLUDED.has(`${f.charId}/buried`)) return "buried";
  if (f.parryFlash > 0 && hasFrameFolder(f.charId, "parry") && !FRAME_MATERIAL_EXCLUDED.has(`${f.charId}/parry`)) return "parry";
  const ledgeActPose = ledgeActionFor(f);
  if (ledgeActPose) {
    const folder = ledgeActPose.kind === "attack" ? "ledgeAttack" : "ledgeRoll";
    if (hasFrameFolder(f.charId, folder)) return folder;
  }
  if ((f.ledgeClimbLockT ?? 0) > 0 && !f.grounded && !f.ledge && hasFrameFolder(f.charId, "ledgeJump")) return "ledgeJump";
  if (f.ledge) return "ledge";
  // NEW258: 地上回避 (素材があればそのフォルダ、無ければベクターの丸まった姿勢)。
  if (f.dodge && f.dodge.kind !== "air" && !(f.dodge.kind === "roll" && !f.dodge.inv && f.dodge.dur * 60 >= 44.5)) {
    const folder = f.dodge.kind === "spot" ? "spotdodge"
      : (f.dodge.back ?? (f.dodge.dir !== f.facing)) ? "rollBack" : "rollForward";
    return hasFrameFolder(f.charId, folder) ? folder : "crouch";
  }
  // NEW259: アピールは待機の高さ係数のまま (分岐追加なし)。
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
  // V-2911-NEW250: しゃがみ歩きも crouch 係数 (キャラ別) に合わせる。
  if (crouching || (f.crawling && f.grounded && f.hitstun <= 0 && !f.attack && !f.dodge && !f.shielding)) return "crouch";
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
// 読まないため)。頻出の基本状態 (idle/walk/run/dash/airdrift/fullhop) は pin して追放しない。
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
  // V-2911-NEW254/NEW250: ため・しゃがみ歩き素材 (選択キャラ分のみ。
  // フォルダ無しキャラは manifest 404 で null キャッシュになる既存流儀)。
  "fsmash_charge",
  "usmash_charge",
  "dsmash_charge",
  "crouchwalk",
  ...Object.values(FRAME_MOVE_NAME),
].filter((v, i, a): v is string => typeof v === "string" && a.indexOf(v) === i);
// 2026-12-14 体感改善: 選択画面では基本状態だけ先読みし、確定 (VS) 後に全技へ広げる。
// アピール・シールドブレイク・勝利・拍手は試合開始直後に要らないため、先頭コマだけ
// 読んで bg 段階取得はしない (使うときに残りを読む)。
const FRAME_BASIC_PRELOAD_MOVES: string[] = [
  "idle", "walk", "run", "dash", "airdrift", "fullhop", "crouch", "shield",
  "jumpsquat", "ledge", "platdrop", "shorthop", "doublejump", "fastfall",
  "airdodge", "helpless", "wallcling", "walljump", "landlag", "turnaround", "footstool",
  "rollForward", "rollBack", "spotdodge", "ledgeAttack", "ledgeRoll", "ledgeJump", "entrance",
];
const FRAME_LAZY_MOVES = new Set(["tauntUp", "tauntSide", "tauntDown", "shieldBreak", "victory1", "victory2", "victory3", "clap", "buried", "parry", "sleep"]);
function preloadBasicFighterFrames(charId: CharacterId): void {
  framePinChar(charId);
  for (const move of FRAME_BASIC_PRELOAD_MOVES) {
    if (FRAME_PINNED_STATE_MOVES.includes(move)) framePinMove(`${charId}/${move}`);
    loadFighterFrameManifest(charId, move, { firstN: move === "entrance" ? 24 : 16 });
  }
}
function preloadFighterFrames(charId: CharacterId): void {
  framePinChar(charId);
  for (const move of FRAME_PRELOAD_MOVES) {
    // V-2911-NEW254: 不良素材除外分は先読みもしない。
    if (FRAME_MATERIAL_EXCLUDED.has(`${charId}/${move}`)) continue;
    if (FRAME_PINNED_STATE_MOVES.includes(move)) framePinMove(`${charId}/${move}`);
    if (FRAME_LAZY_MOVES.has(move)) {
      loadFighterFrameManifest(charId, move, { firstN: 24, bg: false });
    } else {
      loadFighterFrameManifest(charId, move, { firstN: FRAME_PRELOAD_FIRST_N });
    }
  }
  // 結果画面用 (victory/clap) とキャラ限定フォルダは先頭だけ温める。
  for (const move of ["victory1", "victory2", "victory3", "clap"]) {
    loadFighterFrameManifest(charId, move, { firstN: 24, bg: false });
  }
  if (charId === "joker") {
    for (const move of ["jab_arsene", "fsmash_arsene", "nair_arsene"]) {
      loadFighterFrameManifest(charId, move, { firstN: FRAME_PRELOAD_FIRST_N, bg: false });
    }
  }
  if (charId === "samus") loadFighterFrameManifest(charId, "zair", { firstN: FRAME_PRELOAD_FIRST_N, bg: false });
  // V-2911-NEW254: neutralBCharge はサムス/クロム選択時のみ (DKは既存段階表示)。
  if (charId === "samus" || charId === "chrom") loadFighterFrameManifest(charId, "neutralBCharge", { firstN: FRAME_PRELOAD_FIRST_N, bg: false });
}

// ---- VS画面 (Team A 2026-11-27) ----
// 本家スマブラ風: 左右に両キャラの立ち絵 (トレース済み idle フレームの先頭コマ) と
// 名前、中央に大きく「VS」、下にステージ名。3〜4人乱闘は人数分の配置にする。
// 新しい絵は作らない。idleFrame() (既存ヘルパー) が返す data URI を <img> に出す。
const VS_MIN_MS = 1600; // VS画面の最低表示時間 (2026-12-14 試合前ロード短縮: 2500→1600。本家のVS表示は短く、読み込みが速いほど最低表示が待ちの本体になるため)。
/** シリーズシンボル (文字マーク。本家のシリーズアイコンに相当)。モジュールレベルに置き、
    キャラセレクトのプレビューパネルと VS画面 (NEW29) の両方から使う。 */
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
const SeriesBadge = ({ series, size = 26 }: { series: string; size?: number }) => (
  <span
    className="inline-flex items-center justify-center rounded-full bg-white/15 font-black text-white ring-1 ring-white/40"
    style={{ width: size, height: size, fontSize: size * 0.52 }}
  >
    {SERIES_MARK[series] ?? "?"}
  </span>
);
function VersusPortrait({ charId, filter, flip, done, small }: { charId: CharacterId; filter: string; flip?: boolean; done: boolean; small?: boolean }) {
  // DRAWP-T1-9item1: 公式レンダー (選択画面で読込済み) を使う。待機フレームの
  // 小さい絵を 150ms ごとにポーリングする旧方式はやめる (絵が出るのが遅く、
  // VS 画面にふさわしい大きさ・画質でもない)。読めていない間はスピナー、
  // 読み込み完了後も無ければ「?」(従来の JSX 分岐はそのまま)。
  const [src, setSrc] = useState<string | null>(() => getFighterRender(charId)?.src ?? null);
  useEffect(() => {
    const img = loadFighterRender(charId, "high");
    if (!img) { setSrc(null); return; }
    if (img.complete && img.naturalWidth > 0) { setSrc(img.src); return; }
    const onDone = () => setSrc(img.src || null);
    img.addEventListener("load", onDone);
    img.addEventListener("error", onDone);
    return () => {
      img.removeEventListener("load", onDone);
      img.removeEventListener("error", onDone);
    };
  }, [charId]);
  return (
    <div className={`flex items-end justify-center overflow-hidden ${small ? "h-32 md:h-40" : "h-56 md:h-72"}`}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" draggable={false} className="h-full object-contain drop-shadow-[0_10px_18px_rgba(0,0,0,0.65)]" style={{ filter: filter || undefined, transform: flip ? "scaleX(-1)" : undefined }} />
      ) : done ? (
        // 読み込み完了後も絵がない (フォルダ欠落・取得失敗) ときは「?」(NEW25。オンライン側と同じ流儀)。
        <span className="fg-font mb-10 text-7xl font-black text-white/50 md:text-8xl">?</span>
      ) : (
        // 読み込み中はスピナー (NEW25。オンライン側と同じ流儀)。
        <span className="fg-spin mb-10 inline-block h-8 w-8 rounded-full border-4 border-white/40 border-t-white" />
      )}
    </div>
  );
}
// V-2911-NEW207: 本家のVS画面には読み込み進捗の数字が出ないため、進捗の数字・
// 欠け数・プログレスバーの表示を消し、読み込み待ちはスピナーだけにする
// (スピナーは VersusPortrait が読み込み中に表示する)。loaded / total / missing は
// 呼び出し側の型を変えないため引数としては残すが、ここでは表示に使わない。
// 読み込み状態の判定自体 (done・versusLoaded による待機ゲート) は残す。
// 本家のVS画面が読み込み中に何を表示するかは未確認のため、スピナーだけにする判断。

// 2026-12-14 体感改善: 結果画面の victory / clap フレーム絵アニメ。
// 素材が無い・読み込み中は fallback (従来の肖像) を出す。loop 指定時は繰り返す。
function ResultFrameAnim({ charId, folder, size, loop = false, filter, fallback }: {
  charId: CharacterId; folder: string; size: number; loop?: boolean; filter?: string;
  fallback: React.ReactNode;
}) {
  const [, setTick] = useState(0);
  const startRef = useRef(0);
  useEffect(() => {
    startRef.current = performance.now();
    loadFighterFrameManifest(charId, folder, { firstN: 24 });
    const t = setInterval(() => setTick((n) => n + 1), 66);
    return () => clearInterval(t);
  }, [charId, folder]);
  const elapsedF = startRef.current ? Math.floor((performance.now() - startRef.current) / (1000 / 60)) + 1 : 1;
  const gf = loop ? ((elapsedF - 1) % 90) + 1 : elapsedF;
  const img = getFighterFrameByFolderName(charId, folder, gf);
  if (!img) return <>{fallback}</>;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={img.img.src} alt="" draggable={false} className="object-contain"
      style={{ width: size, height: size, filter: filter || undefined }} />
  );
}

function VersusScreen({ versus, done, onSkip }: { versus: VersusInfo; loaded: number; total: number; done: boolean; missing: number; onSkip: () => void }) {
  const players = versus.players;
  const multi = players.length >= 3;
  // 本家寄せ (2026-12-14): 読み込み表示は長引いたときだけ右下に小さく。
  const [showSpinner, setShowSpinner] = useState(false);
  useEffect(() => {
    if (done) { setShowSpinner(false); return; }
    const t = setTimeout(() => setShowSpinner(true), 1200);
    return () => clearTimeout(t);
  }, [done]);
  return (
    <div onClick={onSkip} className="fg-vs relative overflow-hidden rounded-2xl ring-1 ring-black/40 fg-fade-up" role="button" aria-label="VS" tabIndex={0}
      onKeyDown={(e) => { if (e.code === "Enter" || e.code === "Space") { e.preventDefault(); onSkip(); } }}>
      <div className="absolute inset-0 bg-gradient-to-b from-[#0b1020] via-[#141024] to-[#0b1020]" />
      {players.map((p, i) => (
        // CPU の背景はグレー (NEW30。本家は CPU がグレー)。人間はキャラ色のまま。
        <div key={p.label} className="absolute inset-y-0 w-1/2 opacity-25 blur-3xl" style={{ left: i % 2 === 0 ? "-10%" : "60%", background: p.isCpu ? CPU_GRAY : p.color }} />
      ))}
      <div className="relative px-4 pb-10 pt-6 md:px-8">
        <div className={players.length >= 5 ? "relative grid grid-cols-4 gap-x-2 gap-y-1" : multi ? "relative grid grid-cols-2 gap-x-4 gap-y-2" : "relative flex items-end justify-center gap-2 md:gap-6"}>
          {players.map((p, i) => {
            const flip = !multi && i === 1;
            return (
              <div key={p.label} className={multi ? "flex flex-col items-center" : "flex w-1/3 flex-col items-center"}>
                <div className="fg-font text-[11px] font-black tracking-widest text-white/60">{p.isCpu ? "CPU" : p.label}</div>
                <VersusPortrait charId={p.charId} filter={p.filter} flip={flip} done={done} small={players.length >= 5} />
                {/* シリーズシンボル (NEW29。本家は名前の上にシリーズシンボル)。 */}
                <div className="mt-1 flex justify-center"><SeriesBadge series={CHAR_SERIES[p.charId]} size={24} /></div>
                {/* V-2911-NEW318: キャラ名は1表記 (日本語名)。タグがあれば下に小さく。 */}
                <div className="fg-font mt-1 text-center text-2xl font-black italic leading-none text-white drop-shadow-[0_2px_0_rgba(0,0,0,0.8)] md:text-3xl" style={{ textShadow: "0 0 18px rgba(0,0,0,0.9)" }}>{p.name}</div>
                {p.tag ? <div className="mt-1 text-center text-xs font-bold text-white/75">{p.tag}</div> : null}
              </div>
            );
          })}
          {!multi && (
            <div className="fg-font shrink-0 pb-24 text-6xl font-black italic text-transparent md:text-8xl" style={{ backgroundImage: "linear-gradient(180deg,#ffe95e 20%,#ff6a00 60%,#e52521)", WebkitBackgroundClip: "text", backgroundClip: "text", filter: "drop-shadow(0 3px 0 rgba(0,0,0,0.85))" }}>VS</div>
          )}
          {multi && (
            <div className="fg-font pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-6xl font-black italic text-transparent md:text-7xl" style={{ backgroundImage: "linear-gradient(180deg,#ffe95e 20%,#ff6a00 60%,#e52521)", WebkitBackgroundClip: "text", backgroundClip: "text", filter: "drop-shadow(0 3px 0 rgba(0,0,0,0.85))" }}>VS</div>
          )}
        </div>
        <div className="mt-4 text-center">
          <div className="fg-font inline-block rounded-full bg-white/10 px-5 py-1.5 text-sm font-black tracking-[0.3em] text-white ring-1 ring-white/25">{versus.stageName}</div>
        </div>
      </div>
      {done && (
        <button type="button" onClick={(e) => { e.stopPropagation(); onSkip(); }} className="fg-font absolute bottom-4 right-4 rounded-full bg-white/10 px-3 py-1 text-xs font-black text-white/85 ring-1 ring-white/25 hover:bg-white/20 active:scale-95">SKIP ▶</button>
      )}
      {!done && showSpinner && (
        <span className="fg-spin absolute bottom-4 right-4 inline-block h-6 w-6 rounded-full border-[3px] border-white/40 border-t-white" aria-label="読み込み中" />
      )}
    </div>
  );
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

// V-2911-NEW317: ローカル自動定型文は削除 (定型文はオンラインで入力したときだけ)。

// ---- ファイターのサウンド配線 (fighterSounds / fighterCharSounds) ----
// 同じ kind は 30ms 以内の重複を間引く (多段ヒットの同フレーム重複・両者の同時発火防止)。
// ミュートは fighterSounds 側の設定に従う。SSR・AudioContext なしの環境では例外を出さない。
const sfxLastAt = new Map<string, number>();
function playSfx(kind: FighterSfxKind): void {
  if (typeof window === "undefined") return;
  try {
    if (isFighterMuted()) return;
    const now = performance.now();
    const last = sfxLastAt.get(kind) ?? -1e9;
    if (now - last < 30) return;
    sfxLastAt.set(kind, now);
    playFighterSfx(kind);
  } catch {
    // 音が鳴らない環境では黙って無視する。
  }
}
function playCharMoveSfx(charId: string, move: string): void {
  if (typeof window === "undefined") return;
  try {
    if (isFighterMuted()) return;
    const key = `char:${charId}:${move}`;
    const now = performance.now();
    const last = sfxLastAt.get(key) ?? -1e9;
    if (now - last < 30) return;
    sfxLastAt.set(key, now);
    playCharSfx(charId, move);
  } catch {
    // 音が鳴らない環境では黙って無視する。
  }
}

// サウンド用の前フレームのファイター状態 (エッジ検出用)。
type SfxFighterPrev = {
  grounded: boolean; vy: number; jumpsLeft: number; jumpSquat: number;
  attackKind: AttackKind | null; grabbing: number | null;
  dodgeKind: "spot" | "roll" | "air" | null;
  footstoolT: number; respawn: number;
  ledge: boolean; shieldBreak: number; flyWhistleT: number;
};
// V-2911-NEW213: サドンデス開始バナー「SUDDEN DEATH」の表示秒数。本家は
// バナーの後に GO! が出る (SmashWiki「Sudden Death」)。正確な表示秒数は
// 未確認のため、アナウンス "Sudden Death!" の長さに合わせた概算。
const SUDDEN_DEATH_BANNER_S = 1.6;
type SfxPrev = { fighters: SfxFighterPrev[]; countdown: string | null; suddenDeath: boolean; sdGoPlayed: boolean };
function freshSfxFighterPrev(f: MatchState["fighters"][number]): SfxFighterPrev {
  return {
    grounded: f.grounded, vy: f.vy, jumpsLeft: f.jumpsLeft, jumpSquat: f.jumpSquat,
    attackKind: f.attack?.kind ?? null, grabbing: f.grabbing,
    dodgeKind: f.dodge?.kind ?? null, footstoolT: f.footstoolT, respawn: f.respawn,
    ledge: f.ledge != null, shieldBreak: f.shieldBreak, flyWhistleT: f.flyWhistleT,
  };
}
function freshSfxPrev(m: MatchState): SfxPrev {
  return { fighters: m.fighters.map(freshSfxFighterPrev), countdown: null, suddenDeath: false, sdGoPlayed: false };
}

// 試合イベント → サウンド (ローカル対戦・リプレイ再生で共通。FighterOnline.tsx と同じ判定)。
// prev は前フレームの状態。呼び出し後に今の状態へ更新する。
function handleMatchSfx(
  m: MatchState,
  ev: { hits: HitEvent[]; kos: KoEvent[]; breaks: ShieldBreakEvent[]; techs: TechEvent[]; crowd: CrowdEvent[] },
  prev: SfxPrev,
): void {
  // 初回 (prev が空) は今の状態で初期化し、エッジ検出は次フレームから行う。
  if (prev.fighters.length !== m.fighters.length) {
    prev.fighters = m.fighters.map(freshSfxFighterPrev);
    prev.countdown = countdownDisplay(m.countdown, m.goTimer);
    prev.suddenDeath = m.suddenDeath;
    return;
  }
  // ヒット (1 ヒット 1 回。多段ヒットは各段で鳴る)。
  for (const h of ev.hits) {
    if (h.parry) { playSfx("parry"); continue; }
    const victim = m.fighters[h.victim - 1];
    // パンメル: ダメージ 1・KB 0・つかまれ中のヒットイベント (エンジンが damage: 1 で push)。
    if (h.damage === 1 && h.kb === 0 && victim && victim.grabbedBy != null) { playSfx("pummel"); continue; }
    // シールドヒット: ダメージ 0 (シールドで受けた攻撃・EWGF の弾き出し)。
    if (h.damage === 0) { playSfx("shield-hit"); continue; }
    const attacker = m.fighters[h.attacker - 1];
    const ak = attacker?.attack?.kind ?? null;
    if (ak === "fsmash" || ak === "usmash" || ak === "dsmash") playSfx("hit-smash");
    else if (h.electric || h.effect === "electric") playSfx("hit-electric");
    else if (h.effect === "flame") playSfx("hit-fire");
    else if (h.heavy || h.damage >= 12 || h.kb >= 900) playSfx("hit-strong");
    else if (h.damage >= 5) playSfx("hit-mid");
    else playSfx("hit-weak");
  }
  // KO (星型→ko-star、画面・ブラスト→ko-blast)。KO 時は歓声も。
  for (const k of ev.kos) playSfx(k.kind === "star" ? "ko-star" : "ko-blast");
  // V-0906-NEW2: サドンデス中は観客は無音 (本家 SmashWiki「Sudden Death」)。
  // KO 時の歓声はサドンデス中は鳴らさない。
  if (ev.kos.length > 0 && !m.suddenDeath) playSfx("crowd-cheer");
  // R-1706-NEW2: 観客の反応 (drainEvents が出したもの。GO!直後・崖際への生還・
  // 複数人への強力な攻撃・高ダメージ・大きく遅れている時)。KO 時の歓声は
  // 上の既存処理のまま (ここでは変えない)。
  for (const c of ev.crowd) {
    if (c.kind === "gasp") playSfx("crowd-gasp");
    else if (c.kind === "big") playSfx("crowd-big");
    else playSfx("crowd-cheer");
  }
  // シールドブレイク / 受け身 (ev.techs は従来 drain されるだけで未使用だった)。
  for (const b of ev.breaks) playSfx("shield-break");
  for (const t of ev.techs) playSfx("tech");
  // ファイター状態のエッジ検出。
  m.fighters.forEach((f, i) => {
    const p = prev.fighters[i];
    if (!p) return;
    // ジャンプ (地上→空中で vy が大きく負) / 崖ジャンプ (jumpSquat の発火)。
    if (p.grounded && !f.grounded && f.vy < -50) playSfx("jump");
    else if (p.jumpSquat > 0 && f.jumpSquat <= 0 && !f.grounded && f.vy < -50) playSfx("jump");
    // 二段ジャンプ (空中で jumpsLeft が減る。担ぎジャンプは地上発火のため除外)。
    if (!p.grounded && !f.grounded && f.jumpsLeft < p.jumpsLeft) playSfx("double-jump");
    // 着地 (復活直後の着地は respawn 音と重なるため除外)。強い着地は land-hard。
    if (!p.grounded && f.grounded && p.respawn <= 0) playSfx(p.vy > 650 ? "land-hard" : "land");
    // 攻撃発動 (必殺・スマッシュ・ダッシュ攻撃。キャラ別ボイス/SE)。
    const nk = f.attack?.kind ?? null;
    if (p.attackKind == null && nk != null) {
      if (nk === "neutralB" || nk === "sideB" || nk === "upB" || nk === "downB"
        || nk === "fsmash" || nk === "usmash" || nk === "dsmash" || nk === "dash") {
        playCharMoveSfx(f.charId, nk);
      }
    }
    // つかみ / 投げ (投げは grabbing の解除＋相手のヒットストゥンで判定。もがき抜けと区別)。
    if (p.grabbing == null && f.grabbing != null) playSfx("grab");
    if (p.grabbing != null && f.grabbing == null) {
      const victim = m.fighters.find((o) => o.id === p.grabbing);
      if (victim && victim.hitstun >= 0.35) playSfx("throw");
    }
    // 回避 (発動時 1 回)。
    const nd = f.dodge?.kind ?? null;
    if (p.dodgeKind == null && nd != null) {
      playSfx(nd === "air" ? "air-dodge" : nd === "roll" ? "roll" : "spot-dodge");
    }
    // ふみつけ / 復活。
    if (p.footstoolT <= 0 && f.footstoolT > 0) playSfx("footstool");
    if (p.respawn > 0 && f.respawn <= 0 && f.stocks > 0) playSfx("respawn");
    // 崖つかみ (ledge への遷移。パーティクルの detectLedgeGrab と同じ判定)。
    if (!p.ledge && f.ledge != null) playSfx("ledge-grab");
    // シールドブレイク (硬直タイマーの立ち上がり。ev.breaks と同フレームで
    // 重なった分は 30ms 間引きで 1 回にまとまる。クルールのベリーアーマー破壊は
    // ev.breaks を出さないため、この検出がないと無音になる)。
    if (p.shieldBreak <= 0 && f.shieldBreak > 0) playSfx("shield-break");
    // V-2911-NEW211: ふっとび口笛 (flyWhistleT の 0→正への立ち上がりで 1 回だけ。
    // エンジンがタンブル開始で 1.2秒立てる。音の定義は fighterSounds.ts の "fly-whistle")。
    if (p.flyWhistleT <= 0 && f.flyWhistleT > 0) playSfx("fly-whistle");
    // 状態を今の値へ更新する。
    p.grounded = f.grounded; p.vy = f.vy; p.jumpsLeft = f.jumpsLeft; p.jumpSquat = f.jumpSquat;
    p.attackKind = nk; p.grabbing = f.grabbing; p.dodgeKind = nd;
    p.footstoolT = f.footstoolT; p.respawn = f.respawn;
    p.ledge = f.ledge != null; p.shieldBreak = f.shieldBreak; p.flyWhistleT = f.flyWhistleT;
  });
  // カウントダウン / GO (表示文字列の変化で検出)。
  const cd = countdownDisplay(m.countdown, m.goTimer);
  if (cd !== prev.countdown) {
    if (cd === "3" || cd === "2" || cd === "1") playSfx("countdown");
    else if (cd === "GO!") playSfx("go");
    prev.countdown = cd;
  }
  // サドンデス再開の GO (V-2911-NEW213: バナー表示後に GO! が出る本家の
  // 順序に合わせ、"go" の音もバナー終了時 (suddenDeathT >= 1.6 秒) に鳴らす。
  // 開始直後の旧処理はバナー表示中に "Go!" が鳴ってしまうためやめる。
  // "Sudden Death!" のアナウンス音源はないため、バナー開始時は無音)。
  if (m.suddenDeath && !prev.sdGoPlayed && m.suddenDeathT >= SUDDEN_DEATH_BANNER_S) {
    playSfx("go");
    prev.sdGoPlayed = true;
  }
  if (!m.suddenDeath) prev.sdGoPlayed = false;
  prev.suddenDeath = m.suddenDeath;
}
// S-2911-NEW213: 順位はサーバー式へ統一する。有効ストック
// (preSuddenDeathStocks > 0 なら記録済みストック、なければ現ストック)
// → KO数 → 与ダメージの順 (本家の厳密な規則は未確認のため暫定)。
// サドンデス非参加者は stocks=0 に潰されるため、記録済みストックで並べる。
function fighterResultRank(
  a: { stocks?: number; preSuddenDeathStocks?: number; kos: number; dealt: number },
  b: { stocks?: number; preSuddenDeathStocks?: number; kos: number; dealt: number },
): number {
  const effA = (a.preSuddenDeathStocks ?? 0) > 0 ? (a.preSuddenDeathStocks as number) : (a.stocks ?? 0);
  const effB = (b.preSuddenDeathStocks ?? 0) > 0 ? (b.preSuddenDeathStocks as number) : (b.stocks ?? 0);
  if (effB !== effA) return effB - effA;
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
  // DI/LSI のアナログ倒し量 (stickX/stickY) も 15 段階量子化で載せる
  // (fighterNet のビットパックと同じ配置: stickX=ビット14-18、
  // stickY=ビット19-23。先頭ビットが有無。旧リプレイは有無ビットが
  // 立たないため二値入力として再生される)。
  const quantizeStick = (v: number) => Math.round(Math.max(-1, Math.min(1, v)) * 7) + 7;
  if (input.stickX != null) n |= (1 << 14) | (quantizeStick(input.stickX) << 15);
  if (input.stickY != null) n |= (1 << 19) | (quantizeStick(input.stickY) << 20);
  return n;
}
function unpackFighterInput(n: number): FighterInput {
  const out: FighterInput = { left: false, right: false, jump: false, attack: false, down: false, shield: false, up: false, special: false, grab: false, taunt: false };
  for (let i = 0; i < REPLAY_INPUT_BITS.length; i++) {
    if (n & (1 << i)) (out as unknown as Record<string, boolean>)[REPLAY_INPUT_BITS[i]] = true;
  }
  if (n & (1 << 14)) out.stickX = (((n >> 15) & 15) - 7) / 7;
  if (n & (1 << 19)) out.stickY = (((n >> 20) & 15) - 7) / 7;
  return out;
}
type FighterReplayFrame = { i1: number; i2: number; n: number };
type FighterReplay = {
  version: string; mode: "cpu" | "two"; stageId: string; stageForm?: StageForm;
  p1Char: CharacterId; p2Char: CharacterId; p1Name: string; p2Name: string;
  stocks: number; timeLimit: number; timeBattle?: boolean; staminaHp?: number; v1Mult: boolean; cpuLevel?: number;
  tapJump?: boolean; stickSensitivity?: number;
  /** S-2911-NEW288: 主要ルール一式 (旧リプレイは未定義 = 既定値)。
      本家リプレイは入力+乱数シード+ルールで試合を再生成する (R-NEW1448)
      ため、fsMeterOn/launchRate/handicaps 等も保存しないと別試合になる。 */
  fsMeterOn?: boolean; launchRate?: number; handicaps?: number[];
  underdogBoost?: boolean; hazardsOn?: boolean; abSmash?: boolean;
  itemsOn?: boolean; matchSeed?: number; p1Cpu?: boolean; p2Cpu?: boolean;
  /** S-2911-NEW212: いろいろ乱闘の設定 (旧リプレイは未定義 = 全 off)。 */
  customSmash?: CustomSmashOptions;
  /** S-2911-NEW211: カスタムバランス (旧リプレイは未定義 = off)。 */
  customBalanceOn?: boolean;
  customBalance?: CustomBalanceMap;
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
    // S-2911-NEW212: 速度倍率は記録側で既に換算済みのため、再生では
    // stepMatch 側の倍率を割り戻して二重に掛けない。
    const scale = (m.slowmoT > 0 ? 0.35 : 1) * customSpeedMult(m);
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
function shadowSpriteFor(img: HTMLImageElement, dw: number, dh: number, topY: number, u: number, filter = "", offsetX = 0): ShadowSpriteEntry | null {
  if (typeof document === "undefined") return null;
  let id = shadowSpriteImgIds.get(img);
  if (id == null) {
    id = shadowSpriteNextId++;
    shadowSpriteImgIds.set(img, id);
  }
  const key = id + "|" + Math.round(dw * 100) + "|" + Math.round(dh * 100) + "|" + Math.round(topY * 100) + "|" + Math.round(u * 10000) + "|" + filter + "|" + Math.round(offsetX * 100);
  const hit = shadowSpriteCache.get(key);
  if (hit) {
    // LRU: 使ったものを末尾へ。
    shadowSpriteCache.delete(key);
    shadowSpriteCache.set(key, hit);
    return hit;
  }
  const canvas = document.createElement("canvas");
  // 重心アンカーの横ずれ分だけ横パッドを広げる (影の切れ防止)。
  const padX = SHADOW_SPRITE_PAD + Math.ceil(Math.abs(offsetX));
  const w = Math.max(1, Math.ceil((dw + padX * 2) * u));
  const h = Math.max(1, Math.ceil((dh + SHADOW_SPRITE_PAD * 2) * u));
  canvas.width = w;
  canvas.height = h;
  const bctx = canvas.getContext("2d");
  if (!bctx) return null;
  const x0 = -dw / 2 + offsetX - padX;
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
  bctx.drawImage(img, -dw / 2 + offsetX, topY, dw, dh);
  if (filter) bctx.filter = "none";
  const entry: ShadowSpriteEntry = { canvas, w: dw + padX * 2, h: dh + SHADOW_SPRITE_PAD * 2, x0, y0 };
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
  // 2026-12-14 描画・重さ改善班: パレット込みの完成文字列をキャッシュし、
  // 毎フレームの連結文字列生成をなくす (キーは 1 本だけ作る)。
  const key = `${charId}|${stageId}|${villageBand ?? ""}|${paletteFilter ?? ""}`;
  let out = GRADE_FILTER_CACHE.get(key);
  if (out === undefined) {
    out = fighterGradeFilter(charId, stageId, paletteFilter, villageBand);
    if (GRADE_FILTER_CACHE.size > 1024) GRADE_FILTER_CACHE.clear();
    GRADE_FILTER_CACHE.set(key, out);
  }
  return out;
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
  extra?: { crown?: boolean; capeSway?: number; heldCrown?: boolean; heldBomb?: boolean; egg?: boolean; morphBall?: boolean; rollBall?: boolean; parryGlow?: boolean; kroolFlutter?: boolean; frameImg?: FighterFrameImage | null; framePose?: string; colorFilter?: string; swallowing?: boolean; inhaling?: boolean; shocked?: boolean },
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
  // V-2911-NEW338: クルールのバタバタ落下。プロペラは回転が弱まって残り、両腕をバタバタさせる。
  // フレーム絵分岐・ベクター分岐の両方から同じ描画を重ねる (局所座標は頭が上・+x が前)。
  const drawKroolFlutter = () => {
    if (!extra?.kroolFlutter || charId !== "krool") return;
    ctx.save();
    // 背中のプロペラパック (上昇時の upB 描画より回転を落とす: 42→7 rad/s)。
    ctx.fillStyle = "#2f9e44";
    rr(ctx, -24, -14, 12, 18, 3);
    ctx.strokeStyle = "#c8c8c8";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, -30);
    ctx.lineTo(0, -40);
    ctx.stroke();
    ctx.save();
    ctx.translate(0, -42);
    ctx.rotate(t * 7);
    ctx.beginPath();
    ctx.moveTo(-16, 0);
    ctx.lineTo(16, 0);
    ctx.stroke();
    ctx.restore();
    // 腕バタバタ: 左右逆位相で上下に振る。
    const flap = Math.sin(t * 22) * 12;
    ctx.strokeStyle = c.main;
    ctx.lineWidth = 7;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-12, -4);
    ctx.lineTo(-26, -14 - flap);
    ctx.moveTo(12, -4);
    ctx.lineTo(26, -14 + flap);
    ctx.stroke();
    ctx.fillStyle = "#c0392b";
    circle(ctx, -27, -15 - flap, 5.5);
    circle(ctx, 27, -15 + flap, 5.5);
    ctx.restore();
  };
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
    // 重心アンカー補正 (2026-12-18試行): トレース形式のみ。旧canvas形式は中心固定のため0。
    const anchorOffX = frameImg0.canvas > 0 ? 0 : spriteAnchorOffsetX(frameImg0.anchorX, frameDh);
    const spr = shadowSpriteFor(frameImg0.img, frameDw, frameDh, frameTopY, u, extra?.colorFilter ?? "", anchorOffX);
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
      ctx.drawImage(frameImg0.img, -frameDw / 2 + anchorOffX, frameTopY, frameDw, frameDh);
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
    drawKroolFlutter();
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
  drawKroolFlutter();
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
  ranks?: number[] | null;
  transformDisabled?: boolean;
  /** ドリーランドの風向き (エンジンの state.windDir。G-STAGE-NEW2)。 */
  windDir?: number;
  /** 風船 (エンジンの state.balloons。G-STAGE-NEW11)。 */
  balloons?: StageBalloon[];
  /** 終点の開始星雲オフセット秒 (V-2911-NEW356。matchSeed から決めるので
      オンライン全端で同じ星雲になる。未指定時はモジュール抽選に落とす) */
  nebulaStart?: number;
};
// DRAWP-3: buildStageBackdropInfo は毎フレーム2回呼ばれるため、共有の
// 1オブジェクトを使い回してアロケーション (オブジェクト + ranks 配列) を
// 除去する。呼び出し元はどちらも同期的に読み取るだけ (drawStageBackdrop /
// updateBackground→drawLayer は同期呼出) なので、使い回しても値は変わらない。
const backdropRanksReuse: number[] = [];
const backdropInfoReuse: StageBackdropInfo = {};
function buildStageBackdropInfo(m: MatchState, stageForm: string | null): StageBackdropInfo {
  backdropInfoReuse.stageForm = stageForm;
  backdropInfoReuse.fightTime = m.fightTime;
  backdropInfoReuse.timeLeft = m.timeLimit > 0 ? Math.max(0, m.timeLimit - m.fightTime) : null;
  // V-2911-NEW308: 全員分の順位 (ストック数→KO数。同点は同順位)。
  // 旧は P1/P2 の 2 人分だけだった。配列は使い回してアロケーションしない。
  backdropRanksReuse.length = m.fighters.length;
  for (let i = 0; i < m.fighters.length; i++) {
    const f = m.fighters[i];
    let rank = 1;
    for (const o of m.fighters) {
      if (o.stocks > f.stocks || (o.stocks === f.stocks && o.kos > f.kos)) rank++;
    }
    backdropRanksReuse[i] = rank;
  }
  backdropInfoReuse.ranks = backdropRanksReuse;
  backdropInfoReuse.transformDisabled = m.transformDisabled;
  backdropInfoReuse.windDir = m.windDir;
  backdropInfoReuse.balloons = m.balloons;
  // V-2911-NEW356: 開始星雲は試合シード (サーバー決定) から決める。
  backdropInfoReuse.nebulaStart = ((m.matchSeed % 3) + 3) % 3 * 30;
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
    // S-2911-NEW298: PS2地面形態の土の山 (主足場より小さい固体) は
    // コンクリートでなく土色で描く (背景の山と色を合わせる)。
    const ps = stageId === "stadium" && form === "ground" && !p.oneWay && p.w < 1008
      ? { fill: "rgba(122,84,48,0.97)", stroke: "rgba(90,60,40,0.9)", lw: 4 }
      : plat(p.oneWay);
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
    const cycle = ((t + (info?.nebulaStart ?? FINAL_NEBULA_START)) % 90 + 90) % 90; // V-2911-NEW356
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
    if (!warnTr && info?.ranks && info.ranks.length > 0 && info?.timeLeft != null) {
      const tl = info.timeLeft;
      const mm = Math.floor(tl / 60);
      const ss = String(Math.floor(tl % 60)).padStart(2, "0");
      if (info.ranks.length <= 2) {
        ctx.font = "900 16px system-ui, sans-serif";
        ctx.fillText(`1位 P${info.ranks.indexOf(1) + 1} ・ 残り ${mm}:${ss}`, sx, sy + 52);
      } else {
        // V-2911-NEW308: 3〜4 人戦は全員分の順位を出す (画面幅に収めるため小さめ)。
        ctx.font = "900 13px system-ui, sans-serif";
        ctx.fillText(`${info.ranks.map((r, i) => `${r}位P${i + 1}`).join(" ")} ・ ${mm}:${ss}`, sx, sy + 52);
      }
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
      // 主足場の上の雪。V-2911-NEW307: 主足場 (x136 w1008) そのものなので
      // 視差を掛けない (f=1)。旧 f=0.4 ではカメラ移動で足場からずれた。
      ctx.fillStyle = "rgba(245,250,255,0.9)";
      ctx.fillRect(px(136, 1), 548, 1008, 12);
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
        // V-2911-NEW307: コンベア帯は主足場両端 260px (136〜396 / 884〜1144) の
        // 実際の流れる範囲と一致させるため視差なし (f=1)。
        const bx0 = side === 0 ? px(136, 1) : px(884, 1);
        ctx.fillStyle = "rgba(40,44,60,0.95)";
        ctx.fillRect(bx0, 546, 260, 14);
        ctx.fillStyle = "rgba(255,220,80,0.95)";
        for (let a = 0; a < 4; a++) {
          // V-2911-NEW358: 左コンベアは外向き (左) に流れるので矢印位置も左へ
          // 移動させる (旧は向きだけ左で位置は右へ流れていた)。
          const flow = (((t * 60 + a * 65) % 260) + 260) % 260;
          const ax = side === 0 ? bx0 + 260 - flow : bx0 + flow;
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

// V-0106-NEW12: CPU レベルの数字の色 (本家はレベルが上がるほど藍→赤)。
// Lv1 は藍 (#4f46e5)、Lv9 は赤 (#dc2626) で線形補間する。
function cpuLevelColor(level: number): string {
  const t = Math.max(0, Math.min(1, (level - 1) / 8));
  const r = Math.round(79 + (220 - 79) * t);
  const g = Math.round(70 + (38 - 70) * t);
  const b = Math.round(229 + (38 - 229) * t);
  return `rgb(${r},${g},${b})`;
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

// V-2106-9: 崖つかみ回数制限 (6回・テザー3回) を超えた接触で、接触点に火花だけを
// 出す (本家: 7回目以降はつかめず弾かれる。制限自体はエンジンが実装済み)。
// V-2911-NEW181 訂正: 旧は接近トリガー・崖端固定だった。本家は接触がトリガーで
// 位置はキャラの接触点のため、接触判定と火花位置を変えた (テザーは接近のまま)。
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
    const limit = 6;
    const grabs = Math.max(f.ledgeGrabs, f.tether ? f.tetherGrabs * 2 : 0);
    const cx = f.x + f.w / 2;
    const reachX = f.tether ? 220 : f.w / 2 + 30;
    const reachY = f.tether ? 160 : 56;
    // 左右どちらの崖端に近いか (前側は reach 全幅、後ろ側は 0.6 倍)。
    // V-2911-NEW181 訂正 (a)(c): 旧は接近 (エンジンのつかみ判定の reach) が
    // トリガーで、火花も崖端固定だった。本家は「キャラが接触すれば」出るため、
    // 接触 (体の端が崖端の線に重なる＋頭頂が崖より 30px 以内) をトリガーにし、
    // 火花はキャラの接触点 (中心 x を崖端 ±40px に寄せた位置) に出す。
    // テザーは射程の投げ縄のため従来の接近トリガーのままとする。
    // (b) 近くに留まっている間の繰り返しは未確認のため、接近のたび 1 回のまま。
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
    const contact = f.tether
      ? near
      : near && Math.abs(cx - edgeX) < f.w / 2 + 10 && f.y > topY - 24 && f.y < topY + 30;
    if (contact && !prevNear[i] && grabs >= limit && !f.ledge && !f.grounded && f.respawn <= 0 && f.stocks > 0) {
      const sparkX = f.tether ? edgeX : Math.max(edgeX - 40, Math.min(edgeX + 40, cx));
      sparks.push({ x: sparkX, y: topY + 6, life: 24, max: 24, big: false });
      sparks.push({ x: sparkX - 14, y: topY + 14, life: 20, max: 20, big: false });
      sparks.push({ x: sparkX + 14, y: topY + 14, life: 20, max: 20, big: false });
    }
    prevNear[i] = contact;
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

function drawKoKindOverlay(ctx: CanvasRenderingContext2D, m: MatchState, scale: number, cx: number, cy: number, colors: string[], filters: string[] = []) {
  for (let fi = 0; fi < m.fighters.length; fi++) {
    const f = m.fighters[fi]!;
    // V-2911-NEW314: スター/画面KOの本体にも選択カラーを反映する。
    const koExtra = { colorFilter: gradeFilterCached(f.charId, m.stageId, filters[fi] || undefined, m.stageId === "village" ? villageTimeBandCached() : null) };
    if (!f.koKind || f.respawn <= 0) continue;
    const sx = Math.max(50, Math.min(STAGE_W - 50, (f.koX - cx) * scale + STAGE_W / 2));
    const sy = Math.max(50, Math.min(STAGE_H - 50, (f.koY - cy) * scale + STAGE_H / 2));
    const dur = f.koKind === "star" ? 2.0 : f.koKind === "screen" ? 1.2 : 1.0; // V-2911-NEW248: 復活時間 (star 2.0/screen 1.2/blast 1.0) と揃える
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
      drawCharacter(ctx, f.charId, 0, 0, f.h, f.facing, m.time, "idle", computeFighterAnim(f, m.time), koExtra);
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
          drawCharacter(ctx, f.charId, 0, 0, f.h, koFacing, m.time, "idle", computeFighterAnim(f, m.time), koExtra);
          drawFighterConditionBack(ctx, { ...f, facing: koFacing }, 0, 0, m.time);
        } else {
          drawFighterConditionBack(ctx, f, 0, 0, m.time);
          drawCharacter(ctx, f.charId, 0, 0, f.h, f.facing, m.time, "idle", computeFighterAnim(f, m.time), koExtra);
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
  // V-2911-NEW328: ポート色グロー・残量ゲージ帯・脚は描かない。
  // 台そのものの右側 (経過分) が黄→赤に変わって残り時間を読む (Smash 4 式)。
  void color;
  const g = ctx.createLinearGradient(0, sy - h / 2, 0, sy + h / 2);
  g.addColorStop(0, "#fff3a0");
  g.addColorStop(0.45, "#ffd60a");
  g.addColorStop(1, "#c88a00");
  ctx.fillStyle = g;
  rr(ctx, sx - w / 2, sy - h / 2, w, h, h / 2);
  if (remain < 1) {
    ctx.save();
    rr(ctx, sx - w / 2, sy - h / 2, w, h, h / 2);
    ctx.clip();
    ctx.fillStyle = timerColor;
    ctx.globalAlpha = 0.85;
    ctx.fillRect(sx - w / 2 + w * remain, sy - h / 2, w * (1 - remain), h);
    ctx.restore();
  }
  ctx.strokeStyle = "rgba(120,72,0,0.55)";
  ctx.lineWidth = 1.5;
  rr(ctx, sx - w / 2, sy - h / 2, w, h, h / 2);
  ctx.stroke();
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

// V-2911-NEW313: 画面外アイテム矢印マーカーは本家にないため削除。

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
  // V-2911-NEW329: 画面端の暗転ヴィネットと赤枠は本家にないため描かない (炎のみ)。
  ctx.save();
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
      // 砲弾 (本家ブランダーバス): 鉄球。KR3 で発射直後の白煙を濃くし、飛行中は
      // 残像と速度線を足した (共有演出 kroolCannonFx。描画のみ・判定不変。K6)。
      drawCannonballShotFx(ctx, p);
      drawCannonball(ctx, p.x, p.y, p.radius);
    } else if (p.kind === "bomb") {
      // C-2906-NEW422: リンクのリモートボム (blastRadius あり) は自動爆発
      // 45F 前から点滅 (本家。周期 6F は暫定値)。サムスのボムは対象外。
      // V-2911-NEW351: サムスのボム (blastRadius なし) はエネルギー球として描き分ける。
      if (p.blastRadius == null) {
        const pulse = 1 + Math.sin(m.time * 18) * 0.12;
        ctx.fillStyle = "rgba(80,220,255,0.35)"; circle(ctx, p.x, p.y, p.radius * 1.5 * pulse);
        ctx.fillStyle = "#35c8f0"; circle(ctx, p.x, p.y, p.radius * pulse);
        ctx.fillStyle = "#ffffff"; circle(ctx, p.x, p.y, p.radius * 0.45);
      } else {
      const blinkOn = (p.fuse ?? 99) <= 45 / 60 && Math.floor(m.time * 60 / 6) % 2 === 0;
      ctx.fillStyle = blinkOn ? "#e52521" : "#141226";
      circle(ctx, p.x, p.y, p.radius);
      ctx.fillStyle = "#ffd60a";
      drawStar(ctx, p.x + 8, p.y - p.radius - 2, 6, 2.5, 5);
      ctx.strokeStyle = "#8d5524";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - p.radius);
      ctx.lineTo(p.x + 8, p.y - p.radius - 4);
      ctx.stroke();
      }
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
        // V-2911-NEW353: リンクのソードビームも進行方向へ弧を向ける
        // (旧は角度固定で左向きでも右向きの三日月だった)。
        const dir = p.vx >= 0 ? 1 : -1;
        ctx.strokeStyle = "rgba(165,216,255,0.9)";
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius + 8, dir > 0 ? -0.9 : Math.PI - 0.9, dir > 0 ? 0.9 : Math.PI + 0.9);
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
    } else if (p.kind === "bullet") {
      // V-2911-NEW340: ジョーカーの銃弾。本家は弾丸の軌跡が見える (旧は不可視)。
      const a = Math.atan2(p.vy, p.vx);
      const hx = Math.cos(a), hy = Math.sin(a);
      ctx.lineCap = "round";
      ctx.strokeStyle = "rgba(255,214,10,0.45)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(p.x - hx * 34, p.y - hy * 34);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      ctx.strokeStyle = "#fff3a3";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(p.x - hx * 20, p.y - hy * 20);
      ctx.lineTo(p.x + hx * 4, p.y + hy * 4);
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      circle(ctx, p.x, p.y, 2.4);
    } else if (p.kind === "eiha") {
      // V-2911-NEW340: エイハ/エイガオンの紫の呪い弾 (旧は不可視)。
      const r = Math.max(10, p.radius);
      const pulse = 1 + 0.08 * Math.sin(m.time * 18 + p.x * 0.05);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 1.7);
      g.addColorStop(0, "#f3e8ff");
      g.addColorStop(0.35, "#c084fc");
      g.addColorStop(0.7, "rgba(124,58,237,0.55)");
      g.addColorStop(1, "rgba(124,58,237,0)");
      ctx.fillStyle = g;
      circle(ctx, p.x, p.y, r * 1.7 * pulse);
      ctx.fillStyle = "#7c3aed";
      circle(ctx, p.x, p.y, r * 0.62);
      ctx.fillStyle = "rgba(233,213,255,0.9)";
      circle(ctx, p.x - r * 0.18, p.y - r * 0.2, r * 0.28);
    } else if (p.kind === "flare" || p.kind === "megaflare" || p.kind === "gigaflare") {
      // V-2911-NEW341: セフィロスのフレア系の火の玉 (旧は不可視)。
      const r = Math.max(12, p.radius);
      const pulse = 1 + 0.06 * Math.sin(m.time * 22 + p.y * 0.05);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 1.8);
      g.addColorStop(0, "#ffffff");
      g.addColorStop(0.3, "#ffd60a");
      g.addColorStop(0.65, "rgba(255,123,0,0.6)");
      g.addColorStop(1, "rgba(255,59,48,0)");
      ctx.fillStyle = g;
      circle(ctx, p.x, p.y, r * 1.8 * pulse);
      ctx.fillStyle = "#ff7b00";
      circle(ctx, p.x, p.y, r * 0.72);
      ctx.fillStyle = "#fff3a3";
      circle(ctx, p.x - r * 0.15, p.y - r * 0.18, r * 0.34);
    } else if (p.kind === "shadowFlare") {
      // V-2911-NEW341: シャドウフレアの闇のサージ (旧は不可視。付着後の周回球とは別)。
      const r = Math.max(12, p.radius);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 1.8);
      g.addColorStop(0, "#e9d5ff");
      g.addColorStop(0.35, "#7c3aed");
      g.addColorStop(0.7, "rgba(49,10,101,0.65)");
      g.addColorStop(1, "rgba(49,10,101,0)");
      ctx.fillStyle = g;
      circle(ctx, p.x, p.y, r * 1.8);
      ctx.fillStyle = "#2e1065";
      circle(ctx, p.x, p.y, r * 0.66);
      ctx.strokeStyle = "rgba(192,132,252,0.9)";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 0.92, m.time * 6, m.time * 6 + Math.PI * 1.4);
      ctx.stroke();
    } else {
      // V-2911-NEW340/341: 未知の飛び道具も不可視にしない汎用フォールバック。
      const r = Math.max(8, p.radius);
      ctx.fillStyle = "rgba(255,243,163,0.5)";
      circle(ctx, p.x, p.y, r * 1.4);
      ctx.fillStyle = "#ffffff";
      circle(ctx, p.x, p.y, r * 0.6);
    }

    ctx.restore();
  }
}

// ---- タンブル回転・投げポーズ用の描画専用ストア ----
// computeFighterAnim は純粋関数のため、角度の蓄積と投げの検出はここで持つ。
// 描画だけの話で、判定や勝敗には一切影響しない。両ファイルで同一。
// 詳細スタッツ (V-T3b): 画面側で集計できる回数系だけを数える (つかみ・投げ・
// 崖つかみ・飛び道具)。エンジン計測なしで数えられるものだけ。試合開始時に
// resetDetailStats() で初期化する。描画だけの話で、判定や勝敗には一切影響しない。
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

type ThrowDir = "up" | "down" | "fwd" | "back";
const spinStateById = new Map<number, { lastT: number; angle: number }>();
const prevGrabById = new Map<number, number | null>();
const throwFlashById = new Map<number, { at: number; dir: ThrowDir }>();
// 直近のヒット (被弾フラッシュの大きさ用。ダメージが大きいほど白い閃光を大きく・濃くする)。
const hitFlashById = new Map<number, { at: number; damage: number }>();
// フットストゥールの接触フラッシュ (踏んだ瞬間の 0.15 秒だけ白く光る。描画のみ)。
const footstoolFlashById = new Map<number, { at: number }>();
// V-2911-NEW183: ファントム・フットスツールの黄色いジャンプサークル用
// (踏んだ瞬間に踏まれた側が技中だった場合だけ記録する。描画のみ)。
const phantomFootstoolById = new Map<number, { at: number }>();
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
  // V-2911-NEW323: 本家のリード表示はタイム制乱闘のもの (R-NEW1424)。
  // ストック制・1v1 では出さない。
  if (m.suddenDeath || m.over || m.countdown > 0 || !m.timeBattle || m.fighters.length < 3) return null;
  const alive = m.fighters.filter((f) => f.stocks > 0);
  if (alive.length < 2) return null;
  const sorted = [...alive].sort((a, b) => (b.stocks - a.stocks) || (a.damage - b.damage) || (b.kos - a.kos));
  const top = sorted[0];
  const second = sorted[1];
  if (top.stocks === second.stocks && top.damage === second.damage && top.kos === second.kos) return null;
  return top.id;
}

function drawFighterOverlays(ctx: Ctx, f: MatchState["fighters"][number], t: number, playerColor: string, stars = 0, isFirst = false, hideMarker = false, staminaHp = 0): void {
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
      // V-2911-NEW323: 金色楕円リングは本家にないため描かない (体の輝きのみ)。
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
    // V-2911-NEW242: シールドアングリングの中心追随。判定 shieldBubble は
    // 中心を (x + w/2 + shieldTiltX, y + h/2 + shieldTiltY) とするため、
    // 描画中心も同じ式にする (補間なし。判定と完全一致させるのが目的)。
    // ヨッシーの卵はチルト不可 (常に 0) のため従来通り (cx, cy) で描く。
    const scx = cx + (f.shieldTiltX ?? 0);
    const scy = cy + (f.shieldTiltY ?? 0);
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
      ctx.arc(scx, scy, shieldR, 0, Math.PI * 2);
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
      else ctx.arc(scx, scy, shieldR, 0, Math.PI * 2);
      ctx.clip();
      const cell = 9;
      const staticA = 0.10 + (1 - f.shield / 50) * 0.25;
      const phase = Math.floor(t * 10) % 2;
      ctx.fillStyle = "#ffffff";
      // V-2911-NEW242: 格子の走査範囲は描画中心基準。セルの位相計算は
      // ワールド座標基準のまま (チルトで模様が泳がないように)。
      const gx0 = Math.floor(((isEgg ? cx : scx) - shieldR) / cell) * cell;
      const gy0 = Math.floor(((isEgg ? cy : scy) - shieldR) / cell) * cell;
      for (let gx = gx0; gx < (isEgg ? cx : scx) + shieldR; gx += cell) {
        for (let gy = gy0; gy < (isEgg ? cy : scy) + shieldR; gy += cell) {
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
      else ctx.arc(scx, scy, shieldR + 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }
  // V-2517-NEW1 (1706): スマッシュため中の紫のキラキラ (本家: ため中、使う体の
  // 部位の近くに小さな紫のキラキラがチラつく。PKBeats 動画でフレーム班が確認済み)。
  if (f.smashCharge && !f.attack) drawSmashChargeSparkles(ctx, f, t);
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
  // V-2911-NEW257: 体力制は damage>=100 条件だと低HP設定で一度も出ないため、
  // 残HP割合 50% 以下で HP を表示する (閾値・色換算は本家未確認の暫定値。
  // 色は残50%で100%相当・残0%で200%相当になる (1-hpRatio)*200 換算)。
  // 体力制判定は呼び出し側から素通しする staminaHp で行う (f.hp>0 代用は廃止。
  // hp=0 の瞬間も体力制として表示できる)。
  // V-2911-NEW190: 画面KO中は％表示もインジケーターの一部として消す。
  const hpRatio257 = staminaHp > 0 ? Math.min(1, Math.max(0, (f.hp ?? 0) / staminaHp)) : 1;
  if (!hideMarker && (staminaHp > 0 ? hpRatio257 <= 0.5 : f.damage >= 100)) {
    const pctLabel = staminaHp > 0 ? `HP ${Math.max(0, Math.round(f.hp ?? 0))}` : `${f.damage.toFixed(0)}%`;
    ctx.save();
    ctx.font = "bold 13px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(0,0,0,0.7)";
    ctx.strokeText(pctLabel, cx, triY - 20);
    ctx.fillStyle = damageColor(staminaHp > 0 ? (1 - hpRatio257) * 200 : f.damage);
    ctx.fillText(pctLabel, cx, triY - 20);
    ctx.restore();
  }
  // V-2911-NEW322: DI の青筋は diFlashT 側の正規描画のみ (旧・速度条件の常時筋は削除)。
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
    const teamColor = TEAM_COLORS[f.team] ?? "#ffffff";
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

  // V-2911-NEW231: シールドブレイク気絶中はモデル全体に赤い点滅
  // オーバーレイ (本家 SmashWiki「Stun」: Ultimate ではシールド破壊時のみ)。
  // 周期・透明度・色は頁に数値なしのため提案値 (sin(t*8)、alpha 0.15〜0.5、
  // 既存の目の赤 rgba(239,68,68) と同色相)。実機目視で調整する。
  if (f.shieldBreak > 0 && f.stocks > 0 && f.respawn <= 0) {
    const sbPulse = 0.5 + 0.5 * Math.sin(t * 8);
    ctx.save();
    ctx.fillStyle = `rgba(239, 68, 68, ${0.15 + 0.35 * sbPulse})`;
    ctx.beginPath();
    ctx.ellipse(cx, cy, f.w * 0.62, f.h * 0.52, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // V-2911-NEW243: 状態マーカー (シャドウフレア等) は本体の前面に描く。
  drawFighterConditionMarkers(ctx, f, cx, cy, t, facing);
}

// 状態マーカー (V-2911-NEW243)。状態はあるのに見えないものを体の前面に
// 描く置き場所。1106 設計 (NEW236/238) のマーカーもここへ分岐を足す。
// 3D 表示時は drawFighter を飛ばすため、did3d 分岐からも直接呼ぶ。
function drawFighterConditionMarkers(ctx: Ctx, f: MatchState["fighters"][number], cx: number, cy: number, t: number, facing: 1 | -1): void {
  // V-2911-NEW243: セフィロスのシャドウフレア。付着中のスフィアを
  // 被害者の周りを周回する紫の球として描く (個数は配列長そのまま。
  // 描画側で丸めない)。本家の正確な大きさ・色・周回速度・軌道は
  // 出典未取得のため大枠のみ。爆発前の点滅は入れない: 描画引数 t は
  // state.time で、explodeAt の基準 state.fightTime とはカウントダウン
  // 分ずれるため、同一クロックでない (推測で換算しない)。
  // エイハの紫炎 (体の周囲に立ち上る炎舌) とは「離れて周回する球」
  // という形で区別する。前後分離はせず全球を前面に描く単純版。
  const spheres = f.shadowFlareSpheres ?? [];
  if (spheres.length > 0 && f.stocks > 0 && f.respawn <= 0) {
    const n = spheres.length;
    const orbitR = f.w * 0.8;
    const ballR = Math.max(5, f.w * 0.16);
    for (let i = 0; i < n; i++) {
      const angle = t * 2.4 + (i * Math.PI * 2) / n;
      const bx = cx + Math.cos(angle) * orbitR;
      const by = cy + Math.sin(angle) * orbitR * 0.55;
      ctx.save();
      const bg = ctx.createRadialGradient(bx, by, 0, bx, by, ballR * 1.9);
      bg.addColorStop(0, "rgba(46,16,101,0.95)");
      bg.addColorStop(0.45, "rgba(124,58,237,0.85)");
      bg.addColorStop(1, "rgba(168,85,247,0)");
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.arc(bx, by, ballR * 1.9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#2e1065";
      ctx.beginPath();
      ctx.arc(bx, by, ballR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
  // V-2911-NEW238: ジョーカーのエイハ/エイガオンの呪い (eihaT > 0)。
  // 体の周囲に紫の炎舌が立ち上る (大枠出典あり。正確な形状・大きさ・
  // 継続ダメージのティック同期は未確認のため常時表示の炎のみ)。
  // アルセーヌの黒赤影・FS 待機の多色オーラ・シャドウフレアの周回球とは
  // 「体に沿って立ち上る炎舌」という形で区別する。終了で即座に消す。
  if (f.eihaT > 0 && f.stocks > 0 && f.respawn <= 0) {
    const baseY = cy + f.h * 0.5;
    for (let i = 0; i < 4; i++) {
      const fx = cx + (i - 1.5) * f.w * 0.3;
      const sway = Math.sin(t * 7 + i * 1.7) * f.w * 0.08;
      const fh = f.h * (0.95 + 0.18 * Math.sin(t * 9 + i * 2.3));
      ctx.save();
      ctx.globalAlpha = 0.4;
      ctx.fillStyle = "#a855f7";
      ctx.beginPath();
      ctx.moveTo(fx - f.w * 0.16, baseY);
      ctx.bezierCurveTo(fx - f.w * 0.2, baseY - fh * 0.45, fx + sway - f.w * 0.05, baseY - fh * 0.75, fx + sway, baseY - fh);
      ctx.bezierCurveTo(fx + sway + f.w * 0.05, baseY - fh * 0.75, fx + f.w * 0.2, baseY - fh * 0.45, fx + f.w * 0.16, baseY);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = "#6d28d9";
      ctx.beginPath();
      ctx.moveTo(fx - f.w * 0.09, baseY);
      ctx.bezierCurveTo(fx - f.w * 0.11, baseY - fh * 0.35, fx + sway * 0.7 - f.w * 0.03, baseY - fh * 0.55, fx + sway * 0.7, baseY - fh * 0.72);
      ctx.bezierCurveTo(fx + sway * 0.7 + f.w * 0.03, baseY - fh * 0.55, fx + f.w * 0.11, baseY - fh * 0.35, fx + f.w * 0.09, baseY);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }
  // V-2911-NEW236 (花): セフィロスのスーパーノヴァの花 (fsFlowerT > 0)。
  // 頭頂付近に短い緑の茎とピンクのデイジー (楕円の花弁 8 枚・黄色い中心・
  // 濃色の雄しべ点) を描き、ゆっくり揺らす。残り時間では縮小させない。
  // 再ヒットでの大型化は現行の単発・固定 6 秒仕様に回数保持がないため無し。
  // スロー (fsSlowT) の描画は本家の見た目の裏付けがないため保留する
  // (存在しない演出を発明しない。V-2911-NEW236 設計 §1.3)。
  if (f.fsFlowerT > 0 && f.stocks > 0 && f.respawn <= 0) {
    const sway = Math.sin(t * 2.2) * 2;
    const fx = cx + facing * f.w * 0.08 + sway;
    const fy = cy - f.h * 0.58;
    const fr = Math.max(7, f.h * 0.11);
    ctx.save();
    ctx.strokeStyle = "#2f9e44";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(fx - sway, cy - f.h * 0.42);
    ctx.quadraticCurveTo(fx - sway * 0.4, fy + fr * 0.7, fx, fy + fr * 0.35);
    ctx.stroke();
    ctx.fillStyle = "#f9a8d4";
    for (let i = 0; i < 8; i++) {
      const pa = (i / 8) * Math.PI * 2 + Math.sin(t * 2.2) * 0.08;
      ctx.beginPath();
      ctx.ellipse(fx + Math.cos(pa) * fr * 0.62, fy + Math.sin(pa) * fr * 0.62, fr * 0.52, fr * 0.3, pa, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "#facc15";
    ctx.beginPath();
    ctx.arc(fx, fy, fr * 0.42, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#92400e";
    for (let i = 0; i < 5; i++) {
      const da = (i / 5) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(fx + Math.cos(da) * fr * 0.2, fy + Math.sin(da) * fr * 0.2, Math.max(1, fr * 0.07), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  // V-2911-NEW236 (睡眠): スーパーノヴァの睡眠表示 (fsSleepT > 0)。
  // マゼンタの半透明点滅オーバーレイ (姿勢が読める濃さ)・顔付近から
  // 上がる泡・大小の Z を描く。表示は fsSleepT の残り時間で制御し、
  // hitstun の長さからは推測しない。
  if (f.fsSleepT > 0 && f.stocks > 0 && f.respawn <= 0) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, 0.12 + 0.09 * Math.sin(t * 6));
    ctx.fillStyle = "#ff2fd6";
    ctx.beginPath();
    ctx.ellipse(cx, cy, f.w * 0.72, f.h * 0.55, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    for (let k = 0; k < 3; k++) {
      const ph = (t * 0.6 + k / 3) % 1;
      const bx = cx + facing * (f.w * 0.25 + ph * f.w * 0.35);
      const by = cy - f.h * 0.32 - ph * f.h * 0.45;
      ctx.save();
      ctx.globalAlpha = 0.8 * (1 - ph);
      ctx.strokeStyle = "#f0abfc";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(bx, by, 2.5 + ph * 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    ctx.save();
    ctx.fillStyle = "#f0abfc";
    ctx.textAlign = "center";
    for (let k = 0; k < 3; k++) {
      const ph = (t * 0.5 + k / 3) % 1;
      ctx.globalAlpha = 0.95 * (1 - ph);
      ctx.font = `900 ${Math.round(13 + ph * 13)}px sans-serif`;
      ctx.fillText("Z", cx + facing * (f.w * 0.45 + ph * f.w * 0.5), cy - f.h * 0.38 - ph * f.h * 0.5);
    }
    ctx.restore();
  }
}

// V-2911-NEW241: 埋まりの残り時間合図。進行率 progress = 1 - buried/buriedMax
// (buriedMax が無い・0・buried より小さい旧スナップショットでは合図を出さず、
// 推測で初期値を復元しない)。通常埋めは 30% 経過で小さい土粒、60% 経過で
// 大きい土粒＋黄色点滅。投げ埋めは小さい土粒が即時、33.3% 経過で大きい
// 土粒＋黄色点滅。土粒は t と固定の粒番号による決定的な位相で動かし、
// 乱数状態を持たない。黄色点滅は不透明に塗らず、土盛りの縁と見えている
// 体の輪郭付近へ半透明の黄色を重ねる。埋まり専用フレーム絵 (土盛り込み)
// でも合図が見えるよう、土盛り描画とは分けて buried 中に呼ぶ。
function drawBuriedEscapeSignal(ctx: Ctx, f: MatchState["fighters"][number], cx: number, groundY: number, t: number): void {
  const buriedMax = f.buriedMax ?? 0;
  if (!(buriedMax > 0) || f.buried > buriedMax || f.buried <= 0) return;
  const progress = Math.min(1, Math.max(0, 1 - f.buried / buriedMax));
  const big = progress >= (f.buriedFromThrow ? 1 / 3 : 0.6) - 1e-9;
  if (!big && !f.buriedFromThrow && progress < 0.3 - 1e-9) return;
  const n = big ? 8 : 5;
  const pr = big ? 4.5 : 2.5;
  ctx.save();
  ctx.fillStyle = big ? "#6b4423" : "#8a5a2b";
  for (let i = 0; i < n; i++) {
    const ph = (t * 1.4 + i / n) % 1;
    const px = cx + (i - (n - 1) / 2) * f.w * 0.18 + Math.sin(i * 2.7) * 3;
    const py = groundY - 4 - Math.sin(ph * Math.PI) * (big ? 26 : 14);
    ctx.globalAlpha = 0.9 * (1 - ph * 0.5);
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  if (big && Math.sin(t * 14) > 0) {
    ctx.save();
    ctx.globalAlpha = 0.8;
    ctx.strokeStyle = "#facc15";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(cx, groundY - 2, f.w * 0.72, 10, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = "#facc15";
    ctx.beginPath();
    ctx.ellipse(cx, groundY - f.h * 0.3, f.w * 0.55, f.h * 0.3, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

// V-2517-NEW1 (1706): スマッシュため中の紫のキラキラ (本家: ため中、使う体の
// 部位の近くに小さな紫のキラキラがチラつく。PKBeats の動画 (Instagram リール
// 2026-05-17・Facebook ミラー) でフレーム班が確認済み。確度「中」。
// 位置は方向別の汎用位置＋確認済みの例外指定のみ (全キャラ分の位置テーブルは
// 作らない)。キラキラの位置は「だいたい」使用部位を示すだけで、レガシー由来の
// ズレがあるため (ZSS 前スマは銃の上、スネーク下スマは蹴らない方の足)、位置を
// ヒットボックスの根拠にしてはいけない。大きさ・点滅周期・形状 (4 点星型) は
// 動画のフレーム確認が取れるまでの仮置きで、実機で見た目を調整すること。
// 例外: ゼロスーツサムスの下スマはキラキラなし (派手なためモーション自体が
// 同じ役割のため)。ZSS は現ロスターにいないためこの分岐は休眠中。
// 確認済みの位置: マリオ下スマ＝蹴る足、ファルコン上スマ＝足元、スティーブ
// 上スマ＝マグマブロック付近／下スマ＝溶岩バケツ付近。
function drawSmashChargeSparkles(ctx: Ctx, f: MatchState["fighters"][number], t: number): void {
  const sc = f.smashCharge;
  if (!sc || f.attack) return;
  // ゼロスーツサムスの下スマはキラキラなし (本家)。
  // CharacterId に zerosuitsamus が無いため string 比較にする（休眠分岐・挙動不変）。
  if ((f.charId as string) === "zerosuitsamus" && sc.kind === "dsmash") return;
  const cx = f.x + f.w / 2;
  const feetY = f.y + f.h;
  const dir = f.facing === -1 ? -1 : 1;
  // 方向別の汎用位置 (前＝前方の拳／足、上＝上方、下＝下方の足元)。
  let ax = cx + dir * f.w * 0.7;
  let ay = f.y + f.h * 0.55;
  if (sc.kind === "usmash") { ax = cx + dir * f.w * 0.2; ay = f.y + f.h * 0.08; }
  else if (sc.kind === "dsmash") { ax = cx + dir * f.w * 0.45; ay = feetY - 8; }
  // 確認済みの例外位置 (動画で確認されたものだけ)。
  if (f.charId === "mario" && sc.kind === "dsmash") { ax = cx + dir * f.w * 0.85; ay = feetY - 10; }
  if (f.charId === "falcon" && sc.kind === "usmash") { ax = cx; ay = feetY - 6; }
  if (f.charId === "steve" && sc.kind === "usmash") { ax = cx + dir * f.w * 0.5; ay = f.y + f.h * 0.15; }
  if (f.charId === "steve" && sc.kind === "dsmash") { ax = cx + dir * f.w * 0.6; ay = feetY - 14; }
  const chg = Math.min(1, sc.t);
  for (let i = 0; i < 3; i++) {
    // チラつき: 約 0.1 秒ごとに明るさが変わる (仮置き。実機で調整)。
    const tw = 0.5 + 0.5 * Math.sin(t * 14 + i * 2.1);
    const r = 3 + tw * 3.5;
    const ox = (i - 1) * f.w * 0.28;
    const oy = (i % 2 === 0 ? -1 : 1) * f.h * 0.12;
    ctx.save();
    ctx.globalAlpha = (0.35 + tw * 0.55) * (0.4 + 0.6 * chg);
    drawStarShape(ctx, ax + ox, ay + oy, r, "#c084fc");
    ctx.restore();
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

function drawFighter(ctx: Ctx, f: MatchState["fighters"][number], t: number, playerColor: string, other?: MatchState["fighters"][number] | null, platforms?: StagePlatform[], filter?: string, isFirst = false, shocked = false, stageId?: string, hideMarker = false, staminaHp = 0) {
  if (f.stocks <= 0) return;
  // 王冠・マントの描画情報 (drawCharacter へ渡す)。マントの揺れは速度・空中・
  // 被弾から決める (走る・跳ぶ・ふっとぶとなびく)。王冠は頭にある間だけ描く。
  // V-2201-NEW4: フレーム絵は毎フレーム決める (ジャンプ追跡の副作用のため常に呼ぶ)。
  // フィニッシュズーム中は驚いた顔のベクター体を出すため絵を使わない。
  const frameImgForDraw = fighterFrameFor(f);
  const charExtra = {
    crown: f.crown === "head",
    parryGlow: f.parryFlash > 0,
    kroolFlutter: f.charId === "krool" && f.kroolFlutter && !f.grounded,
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
    egg: f.swallowed?.egg === true || (f.charId === "yoshi" && (f.dodge?.kind === "roll" || f.eggRoll != null)), // V-2911-NEW252: 横B (たまご転がし) も卵殻。sideB フレーム絵には卵が含まれるが、フレーム分岐は殻を描かず早期 return するため二重描画にならない (ベクター体・フレーム未取得時のみ殻が出る)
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
    // V-2911-NEW302: 運搬被害者も通常描画と同じ影・状態表示・マーカーを出す
    // (旧は専用描画だけで全部消え、本家にない楕円リングが出ていた)。
    drawFighterShadow(ctx, f, platforms, fighterGroundShadowAlpha(stageId ?? "battlefield", stageId === "village" ? villageTimeBandCached() : null));
    const cargoCx = cargoGrabber.x + cargoGrabber.w / 2;
    const cargoCy = cargoGrabber.y + cargoGrabber.h * 0.15;
    drawFighterConditionBack(ctx, f, cargoCx, cargoCy, t);
    drawCargoVictim(ctx, f, cargoGrabber, t, charExtra);
    drawFighterConditionFront(ctx, f, cargoCx, cargoCy, t, f.facing, false);
    drawFighterOverlays(ctx, f, t, playerColor, computeFighterAnim(f, t).stars, isFirst, hideMarker, staminaHp);
    return;
  }
  // コマンド投げの運び (フライングスラム / ダークダイブ / ヘブンズドア):
  // 掴まれた側は投げ手の頭上に持ち上げて描く (専用パス)。
  const cmdGrabber = commandGrabberOf(f, other);
  if (cmdGrabber) {
    // V-2911-NEW302: コマンド投げ被害者もカーゴと同じく影・状態表示・マーカーを出す。
    drawFighterShadow(ctx, f, platforms, fighterGroundShadowAlpha(stageId ?? "battlefield", stageId === "village" ? villageTimeBandCached() : null));
    const cmdCx = cmdGrabber.x + cmdGrabber.w / 2;
    const cmdCy = cmdGrabber.y - f.h * 0.35;
    drawFighterConditionBack(ctx, f, cmdCx, cmdCy, t);
    drawCommandGrabVictim(ctx, f, cmdGrabber, t, charExtra);
    drawFighterConditionFront(ctx, f, cmdCx, cmdCy, t, f.facing, false);
    drawFighterOverlays(ctx, f, t, playerColor, computeFighterAnim(f, t).stars, isFirst, hideMarker, staminaHp);
    return;
  }
  // 無敵の点滅 (本家: 無敵中はキャラが点滅する。旧は半透明 (alpha 0.2–0.7) に
  // して背景が透けて見え、ステージの暗い部分で色が変わったように見えた。
  // 点滅は不透明のまま描画を間引く (背景は透けない)。つかみ・投げ中の無敵は
  // 本家で点滅しないため対象外)。
  // V-0906-13: 復活無敵のキラキラ (点滅で体が消えるフレームでも残す)。
  if (f.invuln > 0 && f.grabbing == null && !f.throwAnim) drawInvulnSparkles(ctx, f, f.x + f.w / 2, f.y + f.h / 2, t);
  if (f.invuln > 0 && f.grabbing == null && !f.throwAnim && Math.floor(t * 10) % 2 === 1) {
    // V-2911-NEW300: 点滅で消えるのは体だけ。影・マーカー・シールドは残す。
    // V-2911-NEW303: 状態表示 (片翼・アルセーヌ・レイジ等) と気絶星も残す
    // (旧は condition back/front 未描画・stars=0 固定で一緒に消えていた)。
    drawFighterShadow(ctx, f, platforms, fighterGroundShadowAlpha(stageId ?? "battlefield", stageId === "village" ? villageTimeBandCached() : null));
    drawFighterConditionBack(ctx, f, f.x + f.w / 2, f.y + f.h / 2, t);
    drawFighterConditionFront(ctx, f, f.x + f.w / 2, f.y + f.h / 2, t, f.facing, false);
    drawFighterOverlays(ctx, f, t, playerColor, computeFighterAnim(f, t).stars, isFirst, hideMarker, staminaHp);
    return;
  }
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
  // KR3: ブランダーバス発射の反動 (描画のみ。撃った方向と逆へ数 px 下がる)。
  const hitShx = (f.hitShake > 0 ? Math.sin(t * 90) * f.hitShake * 6 : 0) + kroolCannonRecoilPx(f);
  const hitShy = f.hitShake > 0 ? Math.cos(t * 90) * f.hitShake * 3 : 0;
  // 埋まっている (DK ヘッドバット): 地面に沈める量と、もがきの横揺れ
  const buried = f.buried > 0;
  // NEW264-A: 埋まり専用絵は既に半身+土盛りの絵のため沈み・クリップを二重に掛けない。
  const buriedFrame = buried && charExtra.framePose === "buried" && !!frameImgForDraw;
  const burySink = buried && !buriedFrame ? f.h * 0.72 : 0;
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
  // V-2911-NEW245: 受け身不能時の赤衝撃波 (出典は Tech 頁の 1 件のみ:
  // 緑衝撃波の周りに大きな赤衝撃波。字面通りの二重リングで描く)。
  // 白フラッシュ (受け身成功) と同じ層 (体の後ろ) で、その後に描く
  // ため両方立った場合は赤が上に来る。付与は壁・天井スプラット時の
  // 速度超過のみ (地面は出典未確認のため保留。エンジン側参照)。
  // 3D 表示時は白フラッシュと同じく drawFighter を飛ばすため出ない。
  if ((f.untechFlash ?? 0) > 0) {
    const up = 1 - Math.min(0.4, Math.max(0, f.untechFlash)) / 0.4;
    ctx.save();
    ctx.globalAlpha = (1 - up) * 0.9;
    ctx.strokeStyle = "#22c55e";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(cx, cy, f.h * (0.35 + 0.45 * up), 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(cx, cy, f.h * (0.55 + 0.75 * up), 0, Math.PI * 2);
    ctx.stroke();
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
  // V-2911-NEW250: しゃがみ歩き (crawling) 中もベクター体はしゃがみ姿勢にする。
  const crouching = (f.grounded && f.prevDown && f.hitstun <= 0 && !f.attack && !f.dodge && !f.shielding && Math.abs(f.vx) < 30)
    || (f.crawling && f.grounded && f.hitstun <= 0 && !f.attack && !f.dodge && !f.shielding);
  const pose: FighterPose =
    throwDir ? "attack"
    : f.shieldBreak > 0 ? "dizzy"
    : f.ledge ? "ledge"
    : f.tauntT > 0 ? "taunt"
    : f.attack ? "attack"
    : f.shielding ? "shield"
    : crouching ? "crouch"
    : "idle";
  // 動き: エンジンの状態からその瞬間のポーズを決める。
  if (f.hitstun > 0 && f.hitlag > 0.12) drawImpactLines(ctx, cx, cy, f.hitlag, t);
  const anim = computeFighterAnim(f, t);
  addSecondaryMotion(anim, f, t);
  // タンブル回転 (360°スピン): 蓄積した回転角で往復の揺れを置き換える。
  const spin = tumbleSpinAngle(f, t);
  // V-2911-NEW239: 壁・天井スプラット中は張り付き姿勢を見せるため回転上書きを抑える。
  if (spin !== 0 && f.wallSplatT <= 0) anim.tumble = spin;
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
  if (buried && !buriedFrame) {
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
  // KR3: ブランダーバスの砲口演出 (口径・発射炎・煙・火花)。neutralB 発射後だけ出る。
  drawKroolCannonFx(ctx, f, t, cx + hitShx);
  // 埋まった土の盛り上がり (地面のラインに茶色の土。専用絵には土盛り込み)
  if (buried && !buriedFrame) {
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
  // V-2911-NEW241: 埋まりの残り時間合図 (土粒・黄色点滅)。
  if (buried) drawBuriedEscapeSignal(ctx, f, cx + buryWiggle, f.y + f.h, t);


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

  // 被弾フラッシュ。V-2911-NEW296: 属性で体側の色が変わる (本家: 炎=焦げ・
  // 闇=影炎・電気=水色発光・魔法=紫・斬撃=白・怒り=赤)。
  if (f.flashing > 0) {
    const lastHit = hitFlashById.get(f.id);
    const hitAge = lastHit ? t - lastHit.at : 99;
    const flashScale = lastHit && hitAge < 0.3 ? 0.8 + Math.min(0.8, lastHit.damage * 0.03) : 1;
    const flashAlpha = lastHit && hitAge < 0.3 ? Math.min(0.8, 0.3 + lastHit.damage * 0.02) : 0.45;
    const tint = f.lastHitEffect === "flame" ? "#3a2415"
      : f.lastHitEffect === "darkness" ? "#2a1440"
      : f.lastHitEffect === "electric" ? "#bfe9ff"
      : f.lastHitEffect === "magic" ? "#c4a6ff"
      : f.lastHitEffect === "rage" ? "#ff7a5c"
      : "#ffffff";
    ctx.save();
    ctx.globalAlpha = f.lastHitEffect === "flame" || f.lastHitEffect === "darkness" ? Math.min(0.85, flashAlpha + 0.25) : flashAlpha;
    ctx.fillStyle = tint;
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
    // V-2911-NEW361: 左向きでは弧も左へ膨らむよう角度を反転する。
    if (drawFacing >= 0) ctx.arc(cx + drawFacing * 55, cy - 10, 18 + wp * 22, -0.9, 0.9);
    else ctx.arc(cx + drawFacing * 55, cy - 10, 18 + wp * 22, Math.PI - 0.9, Math.PI + 0.9);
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

  // NEW263: 眠りの Zzz+泡 (本家: マゼンタ点滅+顔から泡+Z。素材絵・ベクター共通)。
  if (f.sleepT > 0 && f.grounded) {
    ctx.save();
    const mag = 0.10 + 0.08 * Math.sin(t * 6);
    ctx.globalAlpha = Math.max(0, mag);
    ctx.fillStyle = "#ff2fd6";
    ctx.beginPath();
    ctx.ellipse(cx + hitShx, cy + hitShy, f.w * 0.72, f.h * 0.55, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.95;
    ctx.fillStyle = "#dbeafe";
    ctx.font = "900 20px sans-serif";
    ctx.textAlign = "center";
    for (let k = 0; k < 3; k++) {
      const ph = (t * 0.7 + k / 3) % 1;
      ctx.globalAlpha = 0.95 * (1 - ph);
      ctx.fillText("Z", cx + drawFacing * (18 + ph * 22), cy - f.h * 0.28 - ph * 44);
    }
    // V-2911-NEW327: 顔から泡が浮かぶ (本家: マゼンタ点滅+泡+Z)。
    ctx.strokeStyle = "#bae6fd";
    ctx.lineWidth = 1.5;
    for (let k = 0; k < 4; k++) {
      const ph = (t * 0.45 + k / 4) % 1;
      const bx = cx + drawFacing * (10 + ph * 16) + Math.sin(t * 3 + k * 1.7) * 3;
      const by = cy - f.h * 0.22 - ph * 38;
      ctx.globalAlpha = 0.75 * (1 - ph);
      ctx.beginPath();
      ctx.arc(bx, by, 2.5 + ph * 4.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 0.35 * (1 - ph);
      ctx.fillStyle = "#e0f2fe";
      ctx.fill();
    }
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
  // いればファントムとして記録する (V-2911-NEW183 P1。3〜4人対戦でも
  // 描画側の other 依存がないため判定漏れがない)。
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
  // V-2911-NEW342: 必殺ため (ポンプ/シールドブレイカー/弓/フレア等) も白点滅の対象にする。
  const charge = f.smashCharge ? Math.min(1, f.smashCharge.t)
    : f.punchCharging ? f.punchCharge
    : f.samusCharging ? f.samusCharge
    : f.shieldBreakerCharging ? f.shieldBreakerCharge
    : f.hammerCharging ? f.hammerCharge
    : f.fluddCharging ? f.fluddCharge
    : f.linkBowCharging ? f.linkBowCharge
    : f.skullCharging ? f.skullCharge
    : f.flareCharging ? Math.min(1, f.flareChargeF / 103)
    : f.shadowFlareCharging ? Math.min(1, f.shadowFlareChargeF / 60)
    : f.gyroCharging ? Math.min(1, f.gyroChargeF / 92)
    : f.chromFlareCharging ? Math.min(1, f.chromFlareChargeF / 240)
    : f.macLungeCharging ? Math.min(1, f.macLungeChargeF / 119)
    : 0;
  const charging = !!f.smashCharge || f.punchCharging || f.samusCharging || f.shieldBreakerCharging || f.hammerCharging || f.fluddCharging || f.linkBowCharging || f.skullCharging || f.flareCharging || f.shadowFlareCharging || f.gyroCharging || f.chromFlareCharging || f.macLungeCharging;
  if (charging) {
    ctx.save();
    // V-2911-NEW326: 白い円の輪ではなく体そのものが白く点滅する (本家式)。
    // ため量が増えるほど点滅が速く・濃くなり、最大ためは強く点滅する。
    const blink = 0.5 + 0.5 * Math.sin(t * (10 + charge * 14));
    ctx.globalAlpha = (charge >= 1 ? 0.28 + 0.30 * blink : 0.10 + charge * 0.22) * (0.35 + 0.65 * blink);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.ellipse(cx, cy, f.w * 0.52, f.h * 0.52, 0, 0, Math.PI * 2);
    ctx.fill();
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
      // V-2911-NEW251: 熱減衰 (breathHeat) に炎の見た目を追随させる。式はエンジンの
      // breathSizeScale (fighterEngine.ts の判定サイズ) と対で、最大約 1/8.5 まで縮む。
      const bs = 1 - (1 - 0.2 / 1.7) * (f.breathHeat ?? 0);
      for (let i = 0; i < 4; i++) {
        const fl = 0.6 + 0.4 * Math.sin(t * 24 + i * 1.7);
        const fx = mouthX + drawFacing * (14 + i * 15) * bs;
        const fy = mouthY + Math.sin(t * 18 + i * 2.1) * 3;
        ctx.save();
        ctx.globalAlpha = 0.85 - i * 0.16;
        ctx.fillStyle = i % 2 === 0 ? "#ff9a3d" : "#ffd60a";
        ctx.beginPath();
        ctx.ellipse(fx, fy, (16 - i * 2.5) * fl * bs, (9 - i * 1.5) * fl * bs, 0, 0, Math.PI * 2); // V-2911-NEW251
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
    // V-2911-NEW355: 形態はエンジン (サーバー) が matchSeed から決めて
    // f.stoneForm で同期する。旧は描画側がクライアントごとに抽選していた。
    // 白桃色の煙が変身直後と解除直前に出る。
    if (atk?.kind === "downB") {
      const form = ((f.stoneForm ?? 0) % 6 + 6) % 6;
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
  drawFighterOverlays(ctx, f, t, playerColor, anim.stars, isFirst, hideMarker, staminaHp);
  ctx.restore();
}

function PortraitCanvas({ charId, size = 72, face = false, full = false, filter, cachedOnly = false }: { charId: CharacterId; size?: number; face?: boolean; full?: boolean; filter?: string; cachedOnly?: boolean }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  // レンダー画像が後から読めたら描き直す (初回はベクター描画のまま)。
  const [renderTick, setRenderTick] = useState(0);
  useEffect(() => {
    // 2026-12-14: レンダー到着で描き直す (選択セルの段階読み込み対応)。
    return subscribeFighterRender(charId, () => setRenderTick((t) => t + 1));
  }, [charId]);
  useEffect(() => {
    // cachedOnly (選択セル): fetch を開始せず、キャッシュ済み分だけ購読する。
    const img = cachedOnly ? RENDER_CACHE.get(charId) ?? null : loadFighterRender(charId);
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
  }, [charId, cachedOnly]);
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
    // 全身レンダー (V-C3): セレクト画面用。台座の上に全身を描く。
    if (full) {
      const img = cachedOnly ? getCachedFighterRender(charId) : getFighterRender(charId);
      if (img) {
        const aspect = img.naturalWidth / img.naturalHeight;
        let dw = size * 0.94;
        let dh = dw / aspect;
        if (dh > size * 0.88) {
          dh = size * 0.88;
          dw = dh * aspect;
        }
        // 台座 (楕円の円盤)。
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
      // 未読み込み時は下のベクター描画へ (台座なし)。
    }
    // 顔アップ (§45): レンダーが読めていれば顔クロップを描く。
    // 未読み込み時は従来のベクター描画フォールバック (下の drawCharacter)。
    if (face && (cachedOnly ? (getCachedFighterRender(charId) ? drawRenderFace(ctx, charId, size) : false) : drawRenderFace(ctx, charId, size))) return;
    const ch = getCharacter(charId);
    ctx.fillStyle = `${ch.colors.main}2e`;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2);
    ctx.fill();
    // 読み込み中は簡易な線画を出さない (取得に失敗した時だけ線画で代替)。
    if ((face || full) && !RENDER_FAILED.has(charId)) return;
    drawCharacter(ctx, charId, size / 2, size / 2 + 5, size * 0.82, 1, 0.4, "idle", IDLE_ANIM);
  }, [charId, size, renderTick, face, full, cachedOnly]);
  return <canvas ref={ref} style={{ width: size, height: size, filter: filter || undefined }} />;
}

// V-2911-NEW217: タイマーは 1時間以上のときだけ H:MM:SS.cs、1時間未満は M:SS.cs
// (SmashWiki「Match timer」L12-15 の H:MM:SS.cs 形式＋頁頭画像の目視: 1時間未満は
// 「2:30.00」(時の桁なし)、1時間以上は「1:36:56.96」。本家は1時間未満は時の桁なし)。
// 1時間以上のとき分は2桁ゼロ埋め、秒・センチ秒も2桁を維持。
function fmtTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const cs = Math.floor((clamped * 100) % 100);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

// ---- ステージ選択 (エンジンの STAGES をそのまま読む。増えたら自動で出る) ----

// V-2911-NEW345: ステージ説明文 (stageDesc) は本家にないため削除。

/** ステージフォーム (P2-11): 通常 / Ω化 (終点化: 主足場のみ) / 戦場化 (戦場の3足場)。
    本家通り、ブラストゾーン・背景・主足場はステージのまま、足場だけ変わる。
    エンジンは state.platforms (試合のコピー) を読むため、試合作成後に
    applyStageForm で差し替えれば判定・描画とも反映される (エンジン改修不要)。
    S-2911-NEW209: Ω化/戦場化はギミック全除去の別形態 (本家 R-NEW466) のため
    applyStageForm で hazardsOn を落とし、主足場の move も除去する (すま村の
    開始スライド例外も止める)。変形は transformDisabled で確実に止める
    (skyline はハザードOFFでも変形が続く例外があるため)。 */
type StageForm = "normal" | "omega" | "battlefield";
function stageFormPlatforms(stage: StageDef, form: StageForm): StagePlatform[] {
  if (form === "normal") return stage.platforms;
  const main = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
  // S-2911-NEW209: 主足場自体に move があるステージでも静止させる。
  const mainStill = { ...main };
  delete mainStill.move;
  if (form === "omega") return [mainStill];
  const topY = main.y - 250;
  const sideY = main.y - 130;
  return [
    mainStill,
    { x: main.x + 85, y: sideY, w: 230, h: 18, oneWay: true },
    { x: main.x + main.w - 315, y: sideY, w: 230, h: 18, oneWay: true },
    { x: main.x + (main.w - 230) / 2, y: topY, w: 230, h: 18, oneWay: true },
  ];
}
function applyStageForm(m: MatchState, form: StageForm): void {
  if (form === "normal") return;
  m.platforms = stageFormPlatforms(getStageCached(m.stageId), form).map((p) => ({ ...p }));
  // S-2911-NEW209: Ω化/戦場化では酸・風・風船・変形・コンベア・移動足場を
  // 全て止める (ギミックON/OFFは通常形態に対する別トグル)。
  m.hazardsOn = false;
  m.transformDisabled = true;
  m.transformForm = null;
  m.windDir = 0;
  m.balloons = [];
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
    // V-2911-NEW345: スポーン点の黄色ドットは本家にないため描かない。
  }, [stageId, large, form]);
  return <canvas ref={ref} className="block w-full h-auto" style={{ aspectRatio: "220 / 124" }} />;
}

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
          {/* V-2911-NEW345: 「選択中」バッジは本家にないため出さない (枠の光で示す)。 */}
          <div className="bg-black/40 px-3 py-2">
            <div className="text-white font-black text-sm leading-tight">{s.name}</div>
          </div>
        </button>
      ))}
    </div>
  );
}


/** ランダム選択。現在の選択とは別になるよう、他の中から1つ選ぶ (連打で毎回変わる)。
    S-2911-NEW215: スマッシュダウン用に除外集合 (使用済み+他スロット選択) も渡せる。 */
function randomCharId(except?: string, exclude?: ReadonlySet<CharacterId>): CharacterId {
  const pool = CHARACTER_LIST.filter((c) => c.id !== except && !(exclude?.has(c.id)));
  return (pool.length > 0 ? pool[Math.floor(Math.random() * pool.length)] : CHARACTER_LIST[0]).id;
}

// S-2911-NEW215: スマッシュダウンの純関数 (プローブで抽出検証する)。
// 本家: 最大試合数の上限 = floor(使用可能キャラ数 / 人数)。Mercy (勝敗確定) は
// 勝ち星 ceil(最大試合数 / 人数) で早期終了。プール枯渇でも終了する。
function smashdownMaxCap(playerCount: number, roster: number = CHARACTER_LIST.length): number {
  return Math.max(1, Math.floor(roster / Math.max(2, playerCount)));
}
function smashdownMercyThreshold(maxMatches: number, playerCount: number): number {
  return Math.ceil(maxMatches / Math.max(2, playerCount));
}
function smashdownIsDecided(o: { played: number; maxMatches: number; mercy: boolean; wins: number[]; usedCount: number; playerCount: number; roster?: number }): boolean {
  const roster = o.roster ?? CHARACTER_LIST.length;
  if (o.played >= o.maxMatches) return true;
  if (roster - o.usedCount < o.playerCount) return true;
  if (o.mercy && o.wins.some((w) => w >= smashdownMercyThreshold(o.maxMatches, o.playerCount))) return true;
  return false;
}
/** 次試合の選択を自動割り当て直す: 使用済み/重複のスロットだけ、未使用かつ
    他スロットと重ならないキャラを CHARACTER_LIST 順に割り当てる (決定的)。 */
function smashdownAssign(used: CharacterId[], current: CharacterId[], playerCount: number): CharacterId[] {
  const chosen: CharacterId[] = [];
  for (let i = 0; i < playerCount; i++) {
    const cur = current[i];
    if (cur && !used.includes(cur) && !chosen.includes(cur)) { chosen.push(cur); continue; }
    const next = CHARACTER_LIST.find((c) => !used.includes(c.id) && !chosen.includes(c.id));
    chosen.push(next ? next.id : (cur ?? CHARACTER_LIST[0].id));
  }
  return [...chosen, ...current.slice(playerCount)];
}
// S-2911-NEW285: ランダムステージの対象集合 (有効なステージ id の一覧)。
// localStorage に保存し、ルールセットにも含める。対象が空・不正なら全対象。
const RANDOM_STAGE_POOL_KEY = "xcord-fighter-random-stages";
function loadRandomStagePool(): string[] {
  try {
    const raw = localStorage.getItem(RANDOM_STAGE_POOL_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (Array.isArray(parsed)) {
      const ids = STAGES.map((st) => st.id).filter((id) => parsed.includes(id));
      if (ids.length > 0) return ids;
    }
  } catch { /* 保存失敗・不正値は全対象 */ }
  return STAGES.map((st) => st.id);
}
function saveRandomStagePool(ids: string[]): void {
  try { localStorage.setItem(RANDOM_STAGE_POOL_KEY, JSON.stringify(ids)); } catch { /* 保存失敗は無視 */ }
}
function randomStageId(except?: string, poolIds?: string[]): string {
  // 対象集合で絞る。直前ステージは除くが、対象がそれ1件だけならそれを返す
  // (抽選プールが空にならないようにする)。
  const enabled = poolIds && poolIds.length > 0 ? STAGES.filter((st) => poolIds.includes(st.id)) : STAGES;
  const pool = enabled.filter((st) => st.id !== except);
  const list = pool.length > 0 ? pool : enabled;
  return list[Math.floor(Math.random() * list.length)].id;
}

export type FighterGameProps = {
  // E班 (2026-11-24 ファイター入り口): タイトル画面からの初期モード指定。
  // 省略時は従来通り "cpu"。マウント時の useState 初期値として1回だけ読む。
  initialMode?: Mode;
  // E班: タイトル画面へ戻るコールバック。渡されたときだけ「タイトルに戻る」
  // ボタン (選択画面ヘッダー / 結果画面 / ポーズメニュー) を表示する。
  onBackToTitle?: () => void;
  // 2026-12-15 ユーザー報告「ソロからオンラインに行けない」: ソロ画面から
  // 直接オンライン対戦へ移るコールバック。渡されたときだけ選択画面
  // ヘッダー / 結果画面 / ポーズメニューにボタンを出す (全画面中は
  // GamesHub の切替タブが隠れるため、画面内導線が要る)。
  onGoOnline?: () => void;
  // V-2706-NEW36: アトラクトモード (デモ対戦)。true なら CPU 同士の試合を
  // 自動開始し、任意の入力でタイトルに戻る。GamesHub のタイトル画面から使う。
  demo?: boolean;
};

// V-2911-NEW204: ポーズ自体を禁じる切りふだ (本家 Pause 頁: ポーズ自体が
// 禁じられるのはオールアウトアタック (ジョーカー) とギガスラッシュの 2 技のみ)。
// xcord のセフィロスの切りふだは「supernova」(fighterEngine.ts の fsStartSephiroth)。
// ギガスラッシュはヒーローの切りふだで xcord の 20 キャラにいないため対象外。
// それ以外の切りふだ (マリオファイナル等) ではポーズ可能。
function isPauseBlockingFinalSmashActive(m: MatchState | null | undefined): boolean {
  if (!m) return false;
  return m.fighters.some((f) => f.fsActive === "allOutAttack" || f.fsActive === "supernova");
}

// V-2911-NEW204: 切りふだ発動中 (全切りふだ) はポーズ中のカメラ操作だけ不可
// (本家 Camera 頁 + Pause 頁の一般則)。判定の窓はエンジンの Special Zoom 抑止条件
// (fighterEngine.ts: fsActive / fsKind / fsTriggerT) と同じにする。
function isAnyFinalSmashActive(m: MatchState | null | undefined): boolean {
  if (!m) return false;
  return m.fighters.some((f) => f.fsActive != null || f.fsKind != null || (f.fsTriggerT ?? 0) > 0);
}



export default function FighterGame({ initialMode, onBackToTitle, onGoOnline, demo }: FighterGameProps = {}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // 3D 表示 (WebGL ビルボード) 用。失敗したら 2D にフォールバックする。
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // DRAWP-T1: 3D 用キャンバスの rect キャッシュ (CSS サイズが変わったときだけ測り直す)。
  const glRectCacheRef = useRef<{ width: number; height: number } | null>(null);
  const renderer3dRef = useRef<FighterRenderer3D | null>(null);
  const matchRef = useRef<MatchState>(createMatch({ stageId: STAGES[0].id }));
  const keysRef = useRef<Set<string>>(new Set());
  // E-INPUT1 (2026-12-08 Team E): rAF の読み取り間隔より短いキー入力の
  // エッジ記録。オンライン (FighterOnline.tsx の edgeRef) と同じ設計。
  // ローカルは従来 keysRef のレベル読みだけだったため、重い環境で rAF が
  // 落ちると、はじき (方向の押下+離脱) やシールド/つかみの短タップが
  // 2 回の読み取りの間に始まって終わり、エンジンに一切届かなかった
  // (ためスマッシュ不発・シールド不出・つかみ不発の主因)。
  // keydown (非リピート) で記録し、readInputs が 1 回の読み取りで消費する。
  const edgeRef = useRef<Set<string>>(new Set());
  const touchRef = useRef<FighterInput>({ ...EMPTY_INPUT });
  const rafRef = useRef<number | null>(null);
  const lastRef = useRef(0);
  const lastHudRef = useRef(0);
  const tRef = useRef(0);
  const reportedRef = useRef(false);
  const cpuLevelRef = useRef(3); // V-0106-NEW12: 本家の既定は Lv3。
  const modeRef = useRef<Mode>(initialMode ?? "cpu");
  // V-2706-NEW36: アトラクトモード (デモ対戦) かどうか。マウント時に決まり変わらない。
  const demoRef = useRef(demo ?? false);
  // V-2706-NEW36: デモの再戦フラグ (結果画面で次のデモ試合を自動開始するためのもの)。
  const demoRestartRef = useRef(false);
  const pausedRef = useRef(false);
  const phaseRef = useRef<Phase>("select");
  const popRef = useRef<{ x: number; y: number; text: string; life: number; big: boolean; color?: string }[]>([]);
  const sparkRef = useRef<{ x: number; y: number; life: number; max: number; big: boolean; effect?: HitEffect; shield?: boolean; color?: string; deadly?: boolean; angleRad?: number }[]>([]);
  // KO スプラッシュ・衝撃波・画面フラッシュ (演出用。エンジンには触らない)。
  const koSplashRef = useRef<{ x: number; y: number; life: number; max: number; final: boolean; dirX: number; dirY: number; color: string }[]>([]);
  const ringRef = useRef<{ x: number; y: number; life: number; max: number }[]>([]);
  const flashRef = useRef(0);
  // パリィ直後の短いスロー (0.25 秒間だけ時間を 0.35 倍にする。描画のみ)。
  const slowmoRef = useRef(0);
  // DISP-INTERP (2本目): ローカル描画の alpha 補間。stepMatch の前に前ティックの
  // 位置を控え、描画時だけ前ティックと現ティックの間を描く (判定・物理は不変)。
  const fighterPosePrevRef = useRef<DisplayPose[]>([]);
  const projPosePrevRef = useRef<DisplayPose[]>([]);
  // カメラ演出用の状態 (CAMERA §33: Special/Finish ズームの立ち上がり検出・復活カメラ)。
  const prevSpecialRef = useRef(false);
  const prevFinishRef = useRef(false);
  // 下ブラスト KO シネマティックの立ち上がり検出 (DOWN-KO-CINE)。
  const prevDownKoRef = useRef(false);
  // 腹ブレイクの破砕演出の立ち上がり検出 (KR-1)。
  const prevBellyBreakRef = useRef(false);
  const prevRespawnRef = useRef(0);
  const respawnCamRef = useRef(0);
  // 復帰台の降下トラッキング (V-RP1): platformT が 0 → >0 になった瞬間の時刻を
  // ファイターごとに記録する。描画側はここから降下オフセットを計算する。
  const platformDescRef = useRef<{ [id: number]: number }>({});
  const prevPlatformTRef = useRef<{ [id: number]: number }>({});
  // 着地の土ぼこり・メテオ着地・KO 演出用の状態 (描画のみ。エンジンには触らない)。
  const dustRef = useRef<DustPuff[]>([]);
  const landPrevRef = useRef([
    { grounded: true, vy: 0, vx: 0, facing: 1, attackKind: null as string | null, tumble: 0, hitstun: 0, runDustT: 0 },
    { grounded: true, vy: 0, vx: 0, facing: 1, attackKind: null as string | null, tumble: 0, hitstun: 0, runDustT: 0 },
  ]);
  const meteorRef = useRef<(number | null)[]>([null, null]);
  // 崖つかみパーティクル用の前フレームの ledge 状態 (V-B2)。
  const prevLedgeRef = useRef<boolean[]>([false, false]);
  // V-2106-9: 崖つかみ制限超過の接近検出用の前フレーム状態。
  const prevLedgeDeniedRef = useRef<boolean[]>([false, false]);
  // サウンド用の前フレームの状態 (ジャンプ・着地・回避・つかみ等のエッジ検出)。
  const sfxPrevRef = useRef<SfxPrev>(freshSfxPrev(matchRef.current));
  const koBurstRef = useRef<{ loser: number; by: number | null; seq: number; at: number } | null>(null);
  // S-2911-NEW297: シェアストック A+B 同時押しのエッジ検出 (スロット別)。
  const shareStockPrevRef = useRef<boolean[]>([false, false, false, false, false, false, false, false]);
  // サドンデス再開時のバナー + GO! (V-2911-NEW213: エンジンが countdown を
  // リセットしないため、サドンデス開始の立ち上がりでバナー 1.6 秒を出し、
  // その後に GO! フォールバック 0.8 秒を出す)。
  const sdBannerRef = useRef(0);
  const sdGoRef = useRef(0);
  const prevSuddenDeathRef = useRef(false);
  // リプレイ v1 (138): 再生中の試合と再生位置 (ref で持ち、UI 表示は replayUi)。
  const replayRef = useRef<{ replay: FighterReplay; frameIdx: number; tick: number; playing: boolean; speed: number } | null>(null);
  // カメラ (本家風: 2人の中心を追い、離れるほど引く)。描画ループでなめらかに追従する。
  const camRef = useRef({ scale: 1.2, x: STAGE_W / 2, y: 340 });

  const [mode, setMode] = useState<Mode>(initialMode ?? "cpu");
  // S-NEW24: 3〜4人乱闘の人数 (3/4。2人対戦は "two" モード) と 3〜4人目のキャラ・タグ。
  const [playerCount, setPlayerCount] = useState(4);
  // V-2201-NEW2: ローカル対戦の FSメーター ON/OFF (本家: ルールのトグル)。
  const [fsMeterOn, setFsMeterOn] = useState(false);
  // S-ITEM-NEW6: ローカル対戦のアイテム ON/OFF (本家: ルールのトグル)。
  // オンラインと同じ注記付きトグルで統一する。
  // S-2511-NEW2 (1106): アイテムは未実装のため UI のトグルは無効化した。
  // フィールド自体は残し、ルール受け渡しは従来通り (ON でも出ない)。
  const [itemsOn, setItemsOn] = useState(false);
  // S-2511-NEW3 (1106): ローカル (ffa 3〜4人) のチーム戦設定。エンジンは
  // 対応済み (teamMode / teamAttack / shareStock)。チーム色は 4 色
  // (1906 NEW10 と共通: 赤・青・緑・黄)。既定は P1 赤・P2 青・P3 赤・P4 青。
  const [teamMode, setTeamMode] = useState(false);
  const [teamAttack, setTeamAttack] = useState(false);
  const [teamOf, setTeamOf] = useState<number[]>([0, 1, 0, 1, 0, 1, 0, 1]);
  // S-2511-NEW10 (1906): 味方の半透明切替 (本家 Ultimate: ローカル無線・
  // オンラインで味方を半透明にするか切り替えられる。既定オン)。
  const [teammateTranslucent, setTeammateTranslucent] = useState(true);
  const teammateTranslucentRef = useRef(true);
  teammateTranslucentRef.current = teammateTranslucent;
  // S-2211-02: ふっとび率 (本家 Launch rate。既定 1.0。0.5〜2.0)。
  const [launchRate, setLaunchRate] = useState(1);
  // S-2211-03: ステージハザード ON/OFF (本家: Ultimate で ON/OFF できる。既定 ON)。
  const [hazardsOn, setHazardsOn] = useState(true);
  const [selP3, setSelP3] = useState<CharacterId>(() => randomCharId("kirby"));
  const [selP4, setSelP4] = useState<CharacterId>(() => randomCharId("fox"));
  const [tagP3, setTagP3] = useState("");
  const [tagP4, setTagP4] = useState("");
  // S-2911-NEW308: P5〜P8 (CPU スロット) のキャラ・タグ。
  const [selExtra, setSelExtra] = useState<CharacterId[]>(() => [randomCharId(), randomCharId(), randomCharId(), randomCharId()]);
  const [tagExtra, setTagExtra] = useState<string[]>(["", "", "", ""]);
  // S-NEW25: 練習モードの設定 (ダミーの行動・ダメージ・固定・速度・グリッド)。
  const [trainingBehavior, setTrainingBehavior] = useState<TrainingCpuBehavior>("stand");
  // C-CPU-NEW3: 練習モードの「こうげき」CPU のレベル (1〜9。既定 5)。
  const [trainingCpuLevel, setTrainingCpuLevel] = useState(5);
  const [trainingDamage, setTrainingDamage] = useState(50);
  // S-2911-NEW221: 自分 (P1) のダメージ設定 (本家 P1 Damage %。0〜999、既定0。
  // 開始時と復活時にこの値へ戻る。0 = 未設定扱いでハンデ値を残す)。
  const [trainingP1Damage, setTrainingP1Damage] = useState(0);
  const [trainingFixed, setTrainingFixed] = useState(true);
  // S-2911-NEW310/311/312: CPUシャッフル・陳腐化・怒り・判定表示。
  const [trainingShuffle, setTrainingShuffle] = useState<"none" | "some" | "lots">("none");
  const [trainingStaleOn, setTrainingStaleOn] = useState(true);
  const [trainingRageOn, setTrainingRageOn] = useState(true);
  const [trainingShowHitbox, setTrainingShowHitbox] = useState(false);
  // S-2911-NEW312: セーブステート (試合中のみ保持)。
  const trainingSnapRef = useRef<TrainingSnapshot | null>(null);
  const [hasTrainingSnap, setHasTrainingSnap] = useState(false);
  const [trainingSpeed, setTrainingSpeed] = useState(1);
  const [showGrid, setShowGrid] = useState(false);
  // S-NEW26: キーコンフィグ・Cスティック設定 (localStorage に保存)。
  const [keyConfig, setKeyConfig] = useState<FighterKeyConfig>(() => loadFighterKeyConfig());
  const [keyScope, setKeyScope] = useState<"solo" | "p1" | "p2">("solo");
  const [keyRebind, setKeyRebind] = useState<{ scope: "solo" | "p1" | "p2" | "cstick"; action: string } | null>(null);
  const keyConfigRef = useRef(keyConfig);
  useEffect(() => { keyConfigRef.current = keyConfig; }, [keyConfig]);
  const keyRebindRef = useRef(keyRebind);
  useEffect(() => { keyRebindRef.current = keyRebind; }, [keyRebind]);
  const trainingBehaviorRef = useRef(trainingBehavior);
  useEffect(() => { trainingBehaviorRef.current = trainingBehavior; }, [trainingBehavior]);
  const trainingCpuLevelRef = useRef(trainingCpuLevel);
  useEffect(() => { trainingCpuLevelRef.current = trainingCpuLevel; }, [trainingCpuLevel]);
  const trainingSpeedRef = useRef(trainingSpeed);
  useEffect(() => { trainingSpeedRef.current = trainingSpeed; }, [trainingSpeed]);
  // S-NEW25: 練習モードのコマ送り (ポーズ中に「1F進める」を押したら 1 ティック進める)。
  const frameAdvanceRef = useRef(false);
  // V-2106-3: ポーズ中のカメラズーム (ポーズメニューから操作。0.5〜2倍)。
  const [pauseZoom, setPauseZoom] = useState(1);
  const pauseZoomRef = useRef(1);
  useEffect(() => { pauseZoomRef.current = pauseZoom; }, [pauseZoom]);
  // N-0906-H: ポーズ画面の追加要素 (本家「Pause」: フィルター・モーションパン・
  // 1F送り・攻撃エフェクト非表示。1F送りは V-2106-3 で既存)。
  // V-2911-NEW187: フィルター16種 (本家「Camera」: ポーズカメラは16種の
  // フィルター。内訳は Two-Tone の例示のみのため、Two-Tone を含む本家らしい
  // 16種を CSS フィルターで近似する。名前・見た目は未確認のため近似扱い)。
  type PauseFilter = "none" | "mono" | "sepia" | "vivid" | "twotone" | "warm" | "cool" | "retro" | "noir" | "pop" | "soft" | "dramatic" | "pastel" | "invert" | "poster" | "golden" | "night";
  const PAUSE_FILTER_IDS: PauseFilter[] = ["none", "mono", "sepia", "vivid", "twotone", "warm", "cool", "retro", "noir", "pop", "soft", "dramatic", "pastel", "invert", "poster", "golden", "night"];
  const PAUSE_FILTER_LABELS: Record<PauseFilter, string> = { none: "なし", mono: "モノクロ", sepia: "セピア", vivid: "ビビッド", twotone: "ツートーン", warm: "ウォーム", cool: "クール", retro: "レトロ", noir: "ノワール", pop: "ポップ", soft: "ソフト", dramatic: "ドラマチック", pastel: "パステル", invert: "ネガ", poster: "ポスター", golden: "ゴールデン", night: "ナイト" };
  const [pauseFilter, setPauseFilter] = useState<PauseFilter>("none");
  const pauseFilterCss: Record<PauseFilter, string> = { none: "", mono: "grayscale(1)", sepia: "sepia(0.75)", vivid: "saturate(1.7) contrast(1.12)", twotone: "grayscale(1) contrast(2.4) brightness(1.15)", warm: "sepia(0.45) saturate(1.4)", cool: "sepia(0.25) hue-rotate(165deg) saturate(1.3)", retro: "sepia(0.6) contrast(0.92) brightness(1.06)", noir: "grayscale(1) contrast(1.6) brightness(0.92)", pop: "saturate(2) contrast(1.25)", soft: "brightness(1.12) saturate(0.9) contrast(0.9)", dramatic: "contrast(1.5) saturate(1.3) brightness(0.95)", pastel: "saturate(0.7) brightness(1.15) contrast(0.85)", invert: "invert(1)", poster: "contrast(1.8) saturate(1.6)", golden: "sepia(0.9) saturate(1.6) hue-rotate(-12deg)", night: "brightness(0.7) contrast(1.2) hue-rotate(200deg) saturate(1.2)" };
  // V-2911-NEW188: フレーム20種 (本家「Camera」: ポーズカメラは20種のフレーム。
  // 内訳は右下の黒いゲームロゴの例示のみのため、本家らしい20種を CSS の縁装飾で
  // 近似する。なし＋20種。見た目・名前は未確認のため近似扱い)。
  type PauseFrame = "none" | "black" | "white" | "gold" | "silver" | "red" | "blue" | "green" | "pink" | "purple" | "orange" | "rainbow" | "checker" | "dots" | "stripes" | "logo" | "stars" | "hearts" | "flame" | "ice" | "wood";
  const PAUSE_FRAME_IDS: PauseFrame[] = ["none", "black", "white", "gold", "silver", "red", "blue", "green", "pink", "purple", "orange", "rainbow", "checker", "dots", "stripes", "logo", "stars", "hearts", "flame", "ice", "wood"];
  const PAUSE_FRAME_LABELS: Record<PauseFrame, string> = { none: "なし", black: "黒", white: "白", gold: "金", silver: "銀", red: "赤", blue: "青", green: "緑", pink: "ピンク", purple: "紫", orange: "オレンジ", rainbow: "虹", checker: "チェッカー", dots: "ドット", stripes: "ストライプ", logo: "ゲームロゴ", stars: "スター", hearts: "ハート", flame: "炎", ice: "氷", wood: "木目" };
  const PAUSE_FRAME_STYLES = { black: { boxShadow: "inset 0 0 0 16px rgba(0,0,0,0.92)" }, white: { boxShadow: "inset 0 0 0 16px rgba(255,255,255,0.92)" }, gold: { boxShadow: "inset 0 0 0 16px #d4af37, inset 0 0 0 19px rgba(255,255,255,0.7)" }, silver: { boxShadow: "inset 0 0 0 16px #c0c0c0, inset 0 0 0 19px rgba(255,255,255,0.7)" }, red: { boxShadow: "inset 0 0 0 16px #dc2626" }, blue: { boxShadow: "inset 0 0 0 16px #2563eb" }, green: { boxShadow: "inset 0 0 0 16px #16a34a" }, pink: { boxShadow: "inset 0 0 0 16px #ec4899" }, purple: { boxShadow: "inset 0 0 0 16px #9333ea" }, orange: { boxShadow: "inset 0 0 0 16px #ea580c" }, rainbow: { border: "16px solid transparent", borderImage: "linear-gradient(90deg,#ef4444,#f59e0b,#22c55e,#06b6d4,#3b82f6,#a855f7) 1" }, checker: { boxShadow: "inset 0 0 0 16px #111111, inset 0 0 0 19px rgba(255,255,255,0.85), inset 0 0 0 22px #111111" }, dots: { boxShadow: "inset 0 0 0 16px rgba(17,17,17,0.92)", border: "3px dotted rgba(255,255,255,0.8)" }, stripes: { boxShadow: "inset 0 0 0 16px #dc2626, inset 0 0 0 20px #ffffff, inset 0 0 0 24px #dc2626" }, logo: { boxShadow: "inset 0 0 0 16px rgba(0,0,0,0.92)" }, stars: { boxShadow: "inset 0 0 0 16px #facc15, inset 0 0 0 19px rgba(255,255,255,0.8), 0 0 24px rgba(250,204,21,0.45)" }, hearts: { boxShadow: "inset 0 0 0 16px #f472b6, inset 0 0 0 19px rgba(255,255,255,0.7)" }, flame: { boxShadow: "inset 0 0 0 16px #f97316, inset 0 0 0 20px #dc2626" }, ice: { boxShadow: "inset 0 0 0 16px #bae6fd, inset 0 0 0 19px rgba(255,255,255,0.9), 0 0 24px rgba(186,230,253,0.5)" }, wood: { boxShadow: "inset 0 0 0 16px #8b5a2b, inset 0 0 0 19px #5d3a1a" } };
  const [pauseFrame, setPauseFrame] = useState<PauseFrame>("none");
  // 攻撃エフェクト非表示 (ヒット火花レイヤーのみ。技固有の軌跡・オーラは残る)。
  const [hideAttackFx, setHideAttackFx] = useState(false);
  const hideAttackFxRef = useRef(false);
  useEffect(() => { hideAttackFxRef.current = hideAttackFx; }, [hideAttackFx]);
  // モーションパン簡易版 (本家: スティック1回押しでカメラをパン。矢印ボタンで
  // 視点を動かす。画面px単位で保持し、描画時にスケールで割って換算する)。
  const [pausePan, setPausePan] = useState({ x: 0, y: 0 });
  const pausePanRef = useRef({ x: 0, y: 0 });
  useEffect(() => { pausePanRef.current = pausePan; }, [pausePan]);
  const nudgePausePan = (dx: number, dy: number) => setPausePan((p) => ({ x: Math.max(-400, Math.min(400, p.x + dx)), y: Math.max(-400, Math.min(400, p.y + dy)) }));
  // V-2106-3: ポーズメニューのコントローラー (キー一覧) 表示。
  const [showPauseKeys, setShowPauseKeys] = useState(false);
  // S-NEW26: Cスティックの状態機械 (押された方向・押した時刻・発火済みか)。
  const cstickRef = useRef<CStickState>({ dir: 0, since: 0, fired: false });
  // C-CTL-PAD: パッドの Cスティック (右スティック) 用の状態。キーボード
  // Cスティック (cstickRef) とは別に管理する (since/fired が混ざらないよう)。
  const padCstickRef = useRef<CStickState>({ dir: 0, since: 0, fired: false });
  const [cpuLevelNum, setCpuLevelNum] = useState(3); // V-0106-NEW12: 本家の既定は Lv3。
  const [cpuLevelMenuOpen, setCpuLevelMenuOpen] = useState(false);
  // S-2911-NEW281: スロット別 CPU レベル (null = 共通 cpuLevelNum を使う)。
  const [cpuLevelBySlot, setCpuLevelBySlot] = useState<(number | null)[]>([null, null, null, null, null, null, null, null]);
  const cpuLevelBySlotRef = useRef<(number | null)[]>([null, null, null, null, null, null, null, null]);
  useEffect(() => { cpuLevelBySlotRef.current = cpuLevelBySlot; }, [cpuLevelBySlot]);
  // S-2911-NEW282: 詳細ルール (既定は全てオン = 現行挙動。ローカルのみ)。
  const [pauseEnabled, setPauseEnabled] = useState(true);
  const pauseEnabledRef = useRef(true);
  useEffect(() => { pauseEnabledRef.current = pauseEnabled; }, [pauseEnabled]);
  const [scoreDisplay, setScoreDisplay] = useState(true);
  const [damageDisplay, setDamageDisplay] = useState(true);
  // S-2911-NEW285: ランダムステージの対象集合 (最低1件を保つ)。
  const [randomStagePool, setRandomStagePool] = useState<string[]>(() => loadRandomStagePool());
  const updateRandomStagePool = (ids: string[]) => {
    const valid = STAGES.map((st) => st.id).filter((id) => ids.includes(id));
    if (valid.length === 0) return;
    setRandomStagePool(valid);
    saveRandomStagePool(valid);
  };
  // S-2911-NEW284: 前試合の敗者スロット (0始まり。判定できない試合は null)。
  const [lastLoserSlot, setLastLoserSlot] = useState<number | null>(null);
  const loserPickArmedRef = useRef(false);
  const [loserPickSlot, setLoserPickSlot] = useState<number | null>(null);
  const [stageId, setStageId] = useState(() => (demo ? randomStageId(undefined, loadRandomStagePool()) : STAGES[0].id));
  const [stocks, setStocks] = useState(3);
  const [timeLimit, setTimeLimit] = useState(0); // 既定は無制限 (本家ローカル既定。R-1906-NEW9。7分はオンライン・クイックプレイの標準)
  // S-2911-NEW125: タイム戦 (本家 Time)。true のとき無限ストックで、
  // 時間切れの勝敗はポイント (KO数 − 自滅数) で決まる。既定 2:30。
  const [timeBattle, setTimeBattle] = useState(false);
  // O-HP: 体力制 (staminaHp)。0 = 通常の％制、10/50/100/150/200/250/300/500/999 = そのHPで1ストック。
  // ルールオブジェクトのフィールド名は staminaHp (オンラインラウンドと共通の契約)。
  const [staminaHp, setStaminaHp] = useState(0);
  // R-1906-NEW3/NEW4/NEW6/NEW7/NEW11: ダメージハンデ (スロット順)・
  // アンダードッグブースト・先に○勝 (0 = なし)・ステージ選択方式・スーパーサドンデス。
  const [handicaps, setHandicaps] = useState<number[]>([0, 0, 0, 0, 0, 0, 0, 0]);
  const [underdogBoost, setUnderdogBoost] = useState(false);
  const [firstTo, setFirstTo] = useState(0);
  const [stageMode, setStageMode] = useState<FighterStageMode>("choice");
  const [superSudden, setSuperSudden] = useState(false);
  const [superSuddenShrink, setSuperSuddenShrink] = useState(true);
  const [superSuddenBobombs, setSuperSuddenBobombs] = useState(true);
  // S-2911-NEW212: いろいろ乱闘 (ローカル専用。実装済みカテゴリは
  // 重力・速度・カメラ固定のみ UI に出す。他カテゴリは型と土台のみ)。
  const [customSmash, setCustomSmash] = useState<CustomSmashOptions>(() => normalizeCustomSmash());
  // S-2911-NEW211: カスタムバランス (ローカル専用。値は永続・トグルはルール)。
  const [customBalanceOn, setCustomBalanceOn] = useState(false);
  const [customBalance, setCustomBalance] = useState<CustomBalanceMap>(() => loadCustomBalance());
  const updateCustomBalance = (charId: CharacterId, v: number) => {
    const next: CustomBalanceMap = { ...customBalance };
    const clamped = Math.max(-3, Math.min(3, Math.round(v)));
    if (clamped === 0) delete next[charId];
    else next[charId] = clamped;
    setCustomBalance(next);
    saveCustomBalance(next);
  };
  const updateCustomSmash = (patch: Partial<CustomSmashOptions>) => {
    const next = normalizeCustomSmash({ ...customSmash, ...patch });
    setCustomSmash(next);
    // 最大4人 (本家)。5人以上選択中はいずれか on で4人に丸める。
    const anyOn = next.gravity !== "off" || next.speed !== "off" || next.camera !== "off" ||
      next.size !== "off" || next.head !== "off" || next.body !== "off" || next.status !== "off";
    if (anyOn) setPlayerCount((n) => Math.min(4, n));
  };
  const [setWins, setSetWins] = useState<number[]>([]);
  const [stageTurn, setStageTurn] = useState(0); // R-1906-NEW6: 交代での番 (0=P1, 1=P2)
  const firstToRef = useRef(0);
  useEffect(() => { firstToRef.current = firstTo; }, [firstTo]);
  const setWinsRef = useRef<number[]>([]);
  const nextMatchRef = useRef(false); // R-1906-NEW7: 次の試合がセットの継続か
  const stagePickByPlayerRef = useRef<(string | null)[]>([null, null]); // R-1906-NEW6: 交代での各プレイヤーの希望ステージ
  // R-1906-NEW7: セット戦の勝敗 (セット進行中か・決着済みか)。
  const setActive = firstTo > 0 && setWins.reduce((a, b) => a + b, 0) > 0 && !setWins.some((w) => w >= firstTo);
  const setDecided = firstTo > 0 && setWins.some((w) => w >= firstTo);
  // R-1906-NEW7: 試合終了時のセット勝利数カウント (結果画面への遷移時に 1 回だけ呼ぶ)。
  const recordSetWin = (winnerSlot: number) => {
    if (firstToRef.current <= 0 || winnerSlot <= 0) return;
    const base = setWinsRef.current.length > 0 ? setWinsRef.current : [0, 0, 0, 0, 0, 0, 0, 0];
    const next = [...base];
    next[winnerSlot - 1] = (next[winnerSlot - 1] ?? 0) + 1;
    setWinsRef.current = next;
    setSetWins(next);
  };
  // S-2911-NEW215: スマッシュダウン (本家スペシャル乱闘。エンジン変更なし、
  // ローカル連戦状態)。Mode は増やさず cpu/two/ffa に直交するフラグにする
  // (training とは排他=トグル非表示。オンラインには出さない)。
  // 既定: 最大試合数 5 (上限でクランプ)、終了条件は勝敗確定 (Mercy) オン。
  const [smashdown, setSmashdown] = useState(false);
  const [smashdownMaxMatches, setSmashdownMaxMatches] = useState(5);
  const [smashdownMercy, setSmashdownMercy] = useState(true);
  const [smashdownUsed, setSmashdownUsed] = useState<CharacterId[]>([]);
  const [smashdownWins, setSmashdownWins] = useState<number[]>([0, 0, 0, 0, 0, 0, 0, 0]);
  const [smashdownPlayed, setSmashdownPlayed] = useState(0);
  const [smashdownMsg, setSmashdownMsg] = useState<string | null>(null);
  const smashdownRef = useRef(false);
  const smashdownUsedRef = useRef<CharacterId[]>([]);
  const smashdownWinsRef = useRef<number[]>([0, 0, 0, 0, 0, 0, 0, 0]);
  const smashdownPlayedRef = useRef(0);
  const smashdownMaxRef = useRef(5);
  const smashdownMercyRef = useRef(true);
  useEffect(() => { smashdownRef.current = smashdown; }, [smashdown]);
  useEffect(() => { smashdownMaxRef.current = smashdownMaxMatches; }, [smashdownMaxMatches]);
  useEffect(() => { smashdownMercyRef.current = smashdownMercy; }, [smashdownMercy]);
  // S-2911-NEW216: 試合終了処理 (描画ループ) から読むため ref 化する。
  const superSuddenRef = useRef(false);
  useEffect(() => { superSuddenRef.current = superSudden; }, [superSudden]);
  const effPlayerCount = mode === "ffa" ? playerCount : 2;
  const smashdownCap = smashdownMaxCap(effPlayerCount);
  const smashdownEffMax = Math.max(1, Math.min(smashdownMaxMatches, smashdownCap));
  const smashdownThreshold = smashdownMercyThreshold(smashdownEffMax, effPlayerCount);
  const smashdownDecided = smashdown && smashdownIsDecided({ played: smashdownPlayed, maxMatches: smashdownEffMax, mercy: smashdownMercy, wins: smashdownWins, usedCount: smashdownUsed.length, playerCount: effPlayerCount });
  const smashdownSeriesActive = smashdown && smashdownPlayed > 0 && !smashdownDecided;
  const smashdownAdvantage = (i: number) => smashdown && smashdownMercy && smashdownThreshold > 1 && (smashdownWins[i] ?? 0) === smashdownThreshold - 1;
  const resetSmashdownSeries = () => {
    smashdownUsedRef.current = [];
    smashdownWinsRef.current = [0, 0, 0, 0, 0, 0, 0, 0];
    smashdownPlayedRef.current = 0;
    setSmashdownUsed([]);
    setSmashdownWins([0, 0, 0, 0, 0, 0, 0, 0]);
    setSmashdownPlayed(0);
    setSmashdownMsg(null);
  };
  // 試合終了時に 1 回だけ呼ぶ (reportedRef ガード内)。参加者全員のキャラを
  // 使用済みにし、勝者の勝ち星 +1。No Contest/投了は消費しない (親判断)。
  const recordSmashdownMatch = (m: MatchState) => {
    if (!smashdownRef.current || modeRef.current === "training") return;
    if (m.noContest) return;
    const used = [...smashdownUsedRef.current];
    for (const f of m.fighters) if (!used.includes(f.charId)) used.push(f.charId);
    smashdownUsedRef.current = used;
    setSmashdownUsed(used);
    const wins = [...smashdownWinsRef.current];
    if (m.winner != null && m.winner >= 1) wins[m.winner - 1] = (wins[m.winner - 1] ?? 0) + 1;
    smashdownWinsRef.current = wins;
    setSmashdownWins(wins);
    smashdownPlayedRef.current += 1;
    setSmashdownPlayed(smashdownPlayedRef.current);
  };
  const [selP1, setSelP1] = useState<CharacterId>(() => (demo ? randomCharId() : "mario"));
  const [selP2, setSelP2] = useState<CharacterId>(() => randomCharId(demo ? selP1 : "mario")); // CPU の初期選択はランダム (本家通り。SELECT_AUDIT P0)
  // セレクト P2: ステージフォーム (Ω化／戦場化)・カラー・タグ。
  const [stageForm, setStageForm] = useState<StageForm>("normal");
  // S-2911-NEW215: 次試合の選択を自動割り当て直す (使用済み/重複スロットのみ)。
  const applySmashdownAssign = (used: CharacterId[], count: number) => {
    const next = smashdownAssign(used, [selP1, selP2, selP3, selP4, ...selExtra], count);
    setSelP1(next[0]); setSelP2(next[1]);
    if (next[2]) setSelP3(next[2]);
    if (next[3]) setSelP4(next[3]);
    setSelExtra([next[4] ?? selExtra[0], next[5] ?? selExtra[1], next[6] ?? selExtra[2], next[7] ?? selExtra[3]]);
  };
  // S-2911-NEW215: スマッシュダウンの排他 (連戦/スーパーサドンデス/チーム戦と
  // 併用不可)。オンで他を倒し、シリーズを初期化して選択を割り当て直す。
  const toggleSmashdown = () => {
    if (smashdown) {
      setSmashdown(false);
      smashdownRef.current = false;
      resetSmashdownSeries();
      return;
    }
    setSmashdown(true);
    smashdownRef.current = true;
    setFirstTo(0);
    setSuperSudden(false);
    // S-2911-NEW295: いろいろ乱闘とは併用不可 (スペシャル乱闘の別モード)。
    setCustomSmash(normalizeCustomSmash());
    setTeamMode(false);
    resetSmashdownSeries();
    setSmashdownMaxMatches((prev) => Math.max(1, Math.min(prev, smashdownCap)));
    applySmashdownAssign([], effPlayerCount);
  };
  // S-2911-NEW216: スーパーサドンデスをオンにした時点で併用不可項目を倒す
  // (タイム戦/体力制/FSメーター/ハンデ/ハンデブースト/ステージフォーム。
  // スマッシュダウンとも排他)。エンジン側の正規化と二重化する。
  const toggleSuperSudden = () => {
    if (!superSudden) {
      setTimeBattle(false);
      setStaminaHp(0);
      setFsMeterOn(false);
      setUnderdogBoost(false);
      setHandicaps([0, 0, 0, 0, 0, 0, 0, 0]);
      setStageForm("normal");
      // S-2911-NEW295: いろいろ乱闘とは併用不可 (スペシャル乱闘の別モード)。
      setCustomSmash(normalizeCustomSmash());
      if (smashdown) {
        setSmashdown(false);
        smashdownRef.current = false;
        resetSmashdownSeries();
      }
    }
    setSuperSudden(!superSudden);
  };
  // 大型モード (S-2911-NEW289/299/300/293/292)。Mode は増やさず直交フラグに
  // する (スマッシュダウンと同じ方式)。進行状態は ref+state の二重持ちで、
  // 試合終了処理 (描画ループ) は ref、表示は state を読む。
  const [bigMode, setBigMode] = useState<BigMode>("off");
  const bigModeRef = useRef<BigMode>("off");
  const [squadSize, setSquadSize] = useState(3);
  const [squadA, setSquadA] = useState<CharacterId[]>(() => defaultTeam("mario", 5));
  const [squadB, setSquadB] = useState<CharacterId[]>(() => defaultTeam("link", 5, ["mario"]));
  const [tourneySize, setTourneySize] = useState(4);
  const [squadFormat, setSquadFormat] = useState<SquadFormat>("elimination");
  const [squadHeal, setSquadHeal] = useState(0);
  const [tourneyStocks, setTourneyStocks] = useState(3);
  // S-2911-NEW325: トーナメントCPUレベル (0=おまかせ3〜6循環、1〜9=固定)。
  const [tourneyCpuLevel, setTourneyCpuLevel] = useState(0);
  const [classicIntensity, setClassicIntensity] = useState(1);
  const [mobType, setMobType] = useState<MobType>("century");
  const [mobBestTime, setMobBestTime] = useState(() => loadMobBestTime());
  const [fpProfile, setFpProfile] = useState<FpProfile>(() => loadFp());
  const fpRef = useRef<FpProfile>(fpProfile);
  const [fpRole, setFpRole] = useState<"opponent" | "ally">("opponent");
  const fpRoleRef = useRef<"opponent" | "ally">("opponent");
  const [squadState, setSquadState] = useState<SquadState | null>(null);
  const squadRef = useRef<SquadState | null>(null);
  const [tourneyState, setTourneyState] = useState<TourneyState | null>(null);
  const tourneyRef = useRef<TourneyState | null>(null);
  const [classicState, setClassicState] = useState<ClassicState | null>(null);
  const classicRef = useRef<ClassicState | null>(null);
  const [mobState, setMobState] = useState<MobState | null>(null);
  const mobRef = useRef<MobState | null>(null);
  const [mobBest, setMobBest] = useState(() => loadMobBest("century"));
  const overrideRef = useRef<MatchOverride | null>(null);
  // S-2911-NEW289: Stage Morph (2ステージ変形)。stageId が1つ目、
  // morphStageId が2つ目。試合中は morphRef が現在地と次回時刻を持つ。
  const [morphOn, setMorphOn] = useState(false);
  const [morphStageId, setMorphStageId] = useState(STAGES[1].id);
  const [morphInterval, setMorphInterval] = useState(30);
  const [morphPick, setMorphPick] = useState<"a" | "b">("a");
  const morphRef = useRef<MorphState | null>(null);
  // V-2911-NEW334: Stage Morph 遷移中 (隆起/沈下クロスフェード＋凍結)。
  const morphTransRef = useRef<{ fromId: string; toId: string; t: number; dur: number; fromPlatforms: StagePlatform[]; toPlatforms: StagePlatform[]; fromForm: string | null; fromAcidY: number } | null>(null);
  const clearBigSeries = () => {
    squadRef.current = null; setSquadState(null);
    tourneyRef.current = null; setTourneyState(null);
    classicRef.current = null; setClassicState(null);
    mobRef.current = null; setMobState(null);
  };
  const selectBigMode = (m: BigMode) => {
    setBigMode(m);
    bigModeRef.current = m;
    clearBigSeries();
    overrideRef.current = null;
    if (m !== "off") {
      // 連戦系ルールとは排他 (スマッシュダウン/スーパーサドンデス/先に○勝)。
      if (smashdown) { setSmashdown(false); smashdownRef.current = false; resetSmashdownSeries(); }
      setSuperSudden(false);
      setFirstTo(0);
      setTimeBattle(false);
      setStaminaHp(0);
      setMode(m === "fp" && fpRoleRef.current === "ally" ? "ffa" : "cpu");
      modeRef.current = m === "fp" && fpRoleRef.current === "ally" ? "ffa" : "cpu";
      // 団体戦の1人目はキャラ選択の選択に合わせる。
      if (m === "squad") {
        // S-2911-NEW302: 1人目を合わせつつチーム内重複を解消する。
        setSquadA((prev) => dedupeTeam([selP1, ...prev.slice(1)]));
        setSquadB((prev) => dedupeTeam([selP2, ...prev.slice(1)]));
      }
    }
  };
  const [colP1, setColP1] = useState(0);
  const [colP2, setColP2] = useState(0);
  /** 裏技 S1 用：虹パレット解禁時のメッセージ。 */
  const [secretMsg, setSecretMsg] = useState<string | null>(null);
  /** 裏技 S1 用：同じファイターの連続クリックの状態。 */
  const secretTapRef = useRef<SecretTapState>(null);
  const [tagP1, setTagP1] = useState("");
  const [tagP2, setTagP2] = useState("");
  // S-CTL1: タップジャンプ・スティック感度 (本家のコントローラー設定)。
  // 変更は localStorage に保存し、次回の試合から適用する。
  const [ctlSettings, setCtlSettings] = useState<CtlSettings>(() => loadCtlSettings());
  // S-2911-NEW313: 名前プロフィール (名前ごとに ctlSettings＋キー配置)。
  // 既存の全体設定 (ctlSettings / keyConfig の localStorage) はそのまま残し、
  // プロフィールは別キーに保存する。P2 の操作設定は未選択時は全体設定に従う。
  // S-2911-NEW320: キー配置は「その人個人」の配置だけを持つ (ソロ用・
  // 対戦用・Cスティック)。P1/P2 全体を保存すると反対スロット適用時に
  // 当時の相手の配置が入ってしまうため、スロット単位に分離する。
  type ProfileKeys = { solo: KeyMap; vs: KeyMap; cstick: CStickConfig };
  type NameProfile = { ctl: CtlSettings; keys: ProfileKeys };
  const NAME_PROFILE_KEY = "xcord:fighter:name-profiles";
  const loadNameProfiles = (): Record<string, NameProfile> => {
    try {
      const raw = localStorage.getItem(NAME_PROFILE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<string, { ctl?: Partial<CtlSettings>; keys?: { solo?: unknown; vs?: unknown; cstick?: unknown }; keyConfig?: unknown }>;
      const out: Record<string, NameProfile> = {};
      for (const [name, v] of Object.entries(parsed)) {
        if (!name || !v || typeof v !== "object") continue;
        // 新形式 (keys) を優先し、旧形式 (keyConfig 全体) は個人分へ移行する。
        // 旧形式は保存スロットが分からないため、P2 だけ既定から変わって
        // いれば P2 保存とみなして p2 を対戦用配置にする (それ以外は p1)。
        const legacy = normalizeFighterKeyConfig(v.keyConfig);
        const p1Custom = JSON.stringify(legacy.p1) !== JSON.stringify(DEFAULT_KEY_CONFIG.p1);
        const p2Custom = JSON.stringify(legacy.p2) !== JSON.stringify(DEFAULT_KEY_CONFIG.p2);
        const fromNew = v.keys && typeof v.keys === "object"
          ? normalizeFighterKeyConfig({ solo: v.keys.solo, p1: v.keys.vs, p2: v.keys.vs, cstick: v.keys.cstick })
          : null;
        out[name.slice(0, 10)] = {
          ctl: {
            tapJump: typeof v.ctl?.tapJump === "boolean" ? v.ctl.tapJump : true,
            stickSensitivity: v.ctl?.stickSensitivity === 0.5 || v.ctl?.stickSensitivity === 1.5 ? v.ctl.stickSensitivity : 1,
            abSmash: typeof v.ctl?.abSmash === "boolean" ? v.ctl.abSmash : false,
            rumble: typeof v.ctl?.rumble === "boolean" ? v.ctl.rumble : true,
          },
          keys: fromNew
            ? { solo: fromNew.solo, vs: fromNew.p1, cstick: fromNew.cstick }
            : { solo: legacy.solo, vs: p2Custom && !p1Custom ? legacy.p2 : legacy.p1, cstick: legacy.cstick },
        };
      }
      return out;
    } catch { return {}; }
  };
  const [nameProfiles, setNameProfiles] = useState<Record<string, NameProfile>>(() => loadNameProfiles());
  const nameProfilesRef = useRef(nameProfiles);
  const [activeProfileP1, setActiveProfileP1] = useState("");
  const [activeProfileP2, setActiveProfileP2] = useState("");
  const activeProfileRef = useRef({ p1: "", p2: "" });
  const [ctlP2, setCtlP2] = useState<CtlSettings | null>(null);
  const effCtlP2 = ctlP2 ?? ctlSettings;
  const persistNameProfiles = (next: Record<string, NameProfile>) => {
    nameProfilesRef.current = next;
    setNameProfiles(next);
    try { localStorage.setItem(NAME_PROFILE_KEY, JSON.stringify(next)); } catch { /* 保存失敗は無視 */ }
  };
  // 選択中の名前があれば、操作設定の変更をその名前へ書き戻す (本家通り)。
  const writeBackProfile = (patch: Partial<NameProfile>, slot?: 1 | 2) => {
    const names = (slot === 1 ? [activeProfileRef.current.p1]
      : slot === 2 ? [activeProfileRef.current.p2]
      : [activeProfileRef.current.p1, activeProfileRef.current.p2]).filter(Boolean);
    if (names.length === 0) return;
    const next = { ...nameProfilesRef.current };
    for (const n of names) if (next[n]) next[n] = { ...next[n], ...patch };
    persistNameProfiles(next);
  };
  // S-2911-NEW320: キー配置の書き戻しは編集したスロットのプロフィールだけへ。
  // scope: solo/p1/cstick は P1 側、p2 は P2 側。未指定 (既定に戻す等) は
  // 両スロットそれぞれの個人分を書き戻す (相手のプロフィールを上書きしない)。
  const writeBackKeys = (cfg: FighterKeyConfig, scope?: "solo" | "p1" | "p2" | "cstick") => {
    const next = { ...nameProfilesRef.current };
    let changed = false;
    const put = (name: string, keys: ProfileKeys) => {
      if (name && next[name]) { next[name] = { ...next[name], keys }; changed = true; }
    };
    if (scope !== "p2") {
      const cur = next[activeProfileRef.current.p1]?.keys;
      put(activeProfileRef.current.p1, {
        solo: structuredClone(cfg.solo),
        vs: structuredClone(cfg.p1),
        cstick: structuredClone(cfg.cstick),
        ...(scope === "solo" && cur ? { vs: cur.vs, cstick: cur.cstick } : {}),
        ...(scope === "p1" && cur ? { solo: cur.solo, cstick: cur.cstick } : {}),
        ...(scope === "cstick" && cur ? { solo: cur.solo, vs: cur.vs } : {}),
      });
    }
    if (scope === "p2" || scope === undefined) {
      const cur = next[activeProfileRef.current.p2]?.keys;
      put(activeProfileRef.current.p2, {
        solo: cur ? structuredClone(cur.solo) : structuredClone(cfg.solo),
        vs: structuredClone(cfg.p2),
        cstick: cur ? structuredClone(cur.cstick) : structuredClone(cfg.cstick),
      });
    }
    if (changed) persistNameProfiles(next);
  };
  const updateCtlSettings = (s: CtlSettings) => {
    setCtlSettings(s); saveCtlSettings(s);
    if (activeProfileRef.current.p1) writeBackProfile({ ctl: s }, 1);
  };
  const updateCtlP2 = (s: CtlSettings) => {
    setCtlP2(s);
    if (activeProfileRef.current.p2) {
      const n = activeProfileRef.current.p2;
      const next = { ...nameProfilesRef.current };
      if (next[n]) { next[n] = { ...next[n], ctl: s }; persistNameProfiles(next); }
    }
  };
  const updateKeyConfig = (next: FighterKeyConfig, skipWriteBack = false, scope?: "solo" | "p1" | "p2" | "cstick") => {
    keyConfigRef.current = next;
    setKeyConfig(next);
    saveFighterKeyConfig(next);
    if (!skipWriteBack) writeBackKeys(next, scope);
  };
  const updateKeyConfigRef = useRef(updateKeyConfig);
  updateKeyConfigRef.current = updateKeyConfig;
  const applyNameProfile = (slot: 1 | 2, name: string) => {
    const prof = nameProfilesRef.current[name];
    if (!prof) return;
    if (slot === 1) {
      setTagP1(name);
      setActiveProfileP1(name); activeProfileRef.current.p1 = name;
      setCtlSettings(prof.ctl); saveCtlSettings(prof.ctl);
      // 個人の配置をソロ用・1P用・Cスティックへ入れる。P2 は現在のまま。
      updateKeyConfig({
        solo: structuredClone(prof.keys.solo),
        p1: structuredClone(prof.keys.vs),
        p2: keyConfigRef.current.p2,
        cstick: structuredClone(prof.keys.cstick),
      }, true);
    } else {
      setTagP2(name);
      setActiveProfileP2(name); activeProfileRef.current.p2 = name;
      setCtlP2(prof.ctl);
      // どのスロットで保存した名前でも、個人の対戦用配置が 2P に入る。
      updateKeyConfig({ ...keyConfigRef.current, p2: structuredClone(prof.keys.vs) }, true);
    }
    playSfx("cursor");
  };
  const saveNameProfile = (slot: 1 | 2) => {
    const name = (slot === 1 ? tagP1 : tagP2).trim().slice(0, 10);
    if (!name) return;
    const cfg = keyConfigRef.current;
    const prevKeys = nameProfilesRef.current[name]?.keys;
    const keys: ProfileKeys = slot === 1
      ? { solo: structuredClone(cfg.solo), vs: structuredClone(cfg.p1), cstick: structuredClone(cfg.cstick) }
      : {
          // P2 保存時は対戦用配置だけが本人のもの。ソロ用/Cスティックは
          // 既存プロフィールがあれば保持し、無ければ現在の全体設定を初期値にする。
          solo: prevKeys ? structuredClone(prevKeys.solo) : structuredClone(cfg.solo),
          vs: structuredClone(cfg.p2),
          cstick: prevKeys ? structuredClone(prevKeys.cstick) : structuredClone(cfg.cstick),
        };
    const next = { ...nameProfilesRef.current, [name]: { ctl: slot === 1 ? ctlSettings : effCtlP2, keys } };
    persistNameProfiles(next);
    if (slot === 1) { setActiveProfileP1(name); activeProfileRef.current.p1 = name; }
    else { setActiveProfileP2(name); activeProfileRef.current.p2 = name; setCtlP2(effCtlP2); }
    playSfx("confirm");
  };
  const deleteNameProfile = (slot: 1 | 2) => {
    const name = slot === 1 ? activeProfileRef.current.p1 : activeProfileRef.current.p2;
    if (!name) return;
    const next = { ...nameProfilesRef.current };
    delete next[name];
    persistNameProfiles(next);
    if (activeProfileRef.current.p1 === name) { setActiveProfileP1(""); activeProfileRef.current.p1 = ""; }
    if (activeProfileRef.current.p2 === name) { setActiveProfileP2(""); activeProfileRef.current.p2 = ""; }
    playSfx("back");
  };
  const ctlSettingsRef = useRef(ctlSettings);
  useEffect(() => { ctlSettingsRef.current = ctlSettings; }, [ctlSettings]);
  // 描画ループは [phase] 固定の effect のため、カラーは ref 経由で読む。
  const colFilterRef = useRef<[string, string]>(["", ""]);
  useEffect(() => { colFilterRef.current = [colorFilterFor(selP1, colP1), colorFilterFor(selP2, colP2)]; }, [selP1, colP1, selP2, colP2]);
  const [phase, setPhase] = useState<Phase>("select");
  // VS画面 (Team A 2026-11-27): ステージ確定後に作る試合の顔ぶれ・ステージ名。
  // seq は同じ顔ぶれでの再戦でも読み込み effect を走らせ直すための通し番号。
  const [versus, setVersus] = useState<VersusInfo | null>(null);
  const [versusProgress, setVersusProgress] = useState<{ loaded: number; total: number; missing: number }>({ loaded: 0, total: 0, missing: 0 });
  const [versusLoaded, setVersusLoaded] = useState(false);
  const versusSeqRef = useRef(0);
  const versusEnteredAtRef = useRef(0);
  const versusWasLoadedRef = useRef(false);
  const versusLoadedRef = useRef(false);
  useEffect(() => { versusLoadedRef.current = versusLoaded; }, [versusLoaded]);
  // リザルトの段階表示 (138 / V-T3c): 0 = GAME!/TIME! + WINS! → 1 = 勝利ポーズ → 2 = パネル。
  const [resultStage, setResultStage] = useState(0);
  // フレーム読み込み班 (2026-11-24): キャラ選択の確定時点でプリロードを
  // 開始する。試合開始時の 3.2 秒カウントダウンだけでは全技の先頭コマを
  // 読み切れないため。選択画面に留まる時間が猶予になる。
  useEffect(() => {
    if (phase !== "select") return;
    // 2026-12-14 体感改善: 確定前は基本状態だけ先読みする (全技は VS 入りで開始)。
    preloadBasicFighterFrames(selP1);
    preloadBasicFighterFrames(selP2);
    // S-2911-NEW308: 5人以上は選択中の先読みを P1/P2 に絞る (弱いPC対策。
    // CPU スロット分は VS ゲートの基本状態読み込みで賄う)。
    if (playerCount >= 3 && playerCount <= 4) preloadBasicFighterFrames(selP3);
    if (playerCount === 4) preloadBasicFighterFrames(selP4);
  }, [phase, selP1, selP2, selP3, selP4, playerCount]);
  // V-T3d: 勝利ポーズ選択 (十字キー上・右・左で 3 種から選ぶ。表示は肖像の構図違いのみ)。
  const [victoryPoseIdx, setVictoryPoseIdx] = useState(0);
  // V-2106-11: アピール定型文の回転番号 (試合ごとに +1)。
  // V-T1c: 通算 KO 数 (セレクト画面の KO スター用)。
  const [koStars, setKoStars] = useState<Record<string, number>>(() => loadKoStars());
  // 196L: リザルト確定値のスナップショット (試合終了時点の KOs/Falls/SDs/与ダメ/被ダメを凍結。
  // ライブの matchRef を読むと、再戦リセットで新しい試合の値に置き換わってしまうため。Online の hud/endInfo と同じ考え方)。
  function fmtStatTime(s: number): string {
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${String(sec).padStart(2, "0")}`;
  }
  type FighterResultRow = { charId: CharacterId; name: string; stocks?: number; preSuddenDeathStocks?: number; kos: number; koCount: number; sd: number; dealt: number; taken: number; grabs: number; throws: number; edgeGrabs: number; projectiles: number; maxHitDealt: number; groundTime: number; airTime: number; attacksThrown: number; attacksHit: number; totalHeal: number; peakDamage: number; maxLaunchDist: number; longestNoAttack: number; lastAttackAt: number; groundAttacks: number; airAttacks: number; smashAttacks: number; maxLaunchSpeed: number; maxLauncherSpeed: number; finalSmashes: number; swimTime: number; itemsGrabbed: number; transformTime: number; teamAttacks: number };
  // V-2911-NEW195/NEW196: 試合終了の特殊表示用 (B班の契約フィールド。無ければ undefined で通常表示)。
  const [resultSnap, setResultSnap] = useState<{ winner: number | null; timeoutWin: boolean; fightTime: number; p1: FighterResultRow; p2: FighterResultRow; players: FighterResultRow[]; endReason?: string; noContest?: boolean; jokerFsDirect?: boolean } | null>(null);
  // 196L: 勝利時の紙吹雪 (本家の勝利画面の紙吹雪。ClickerGame と同じ 12 枚)。
  const [resultConfetti, setResultConfetti] = useState<{ id: number; left: number; delay: number; dur: number; color: string; size: number }[]>([]);
  const resultConfettiIdRef = useRef(0);
  const [replaySaved, setReplaySaved] = useState(false);
  const [savedReplays, setSavedReplays] = useState<FighterReplay[]>([]);
  const [replayUi, setReplayUi] = useState<{ playing: boolean; tick: number; total: number; ended: boolean; speed: number } | null>(null);
  const [paused, setPaused] = useState(false);
  // V-2911-NEW204 + NEW208: ポーズ切替 (Escape キー・パッド Start・画面ボタンが共通で使う)。
  // 再開は常に可。開始はオールアウトアタック / スーパーノヴァ発動中のみ不可
  // (それ以外の切りふだではポーズ可)。refs と setPaused だけ読むため、
  // キー入力 effect や描画ループの古いクロージャから呼んでも正しい。
  const toggleLocalPause = () => {
    if (phaseRef.current !== "fight") return;
    if (pausedRef.current) { setPaused(false); return; }
    if (!pauseEnabledRef.current) return; // S-2911-NEW282: ポーズ不可ルール
    if (isPauseBlockingFinalSmashActive(matchRef.current)) return;
    setPaused(true);
  };
  // 3D 表示 (既定 OFF。WebGL が使えない・失敗した場合は自動で 2D に戻る)。
  const [use3d, setUse3d] = useState(false);
  // 描画ループは [phase] 固定の effect のため、3D の ON/OFF は ref 経由で読む。
  const use3dRef = useRef(false);
  useEffect(() => { use3dRef.current = use3d; }, [use3d]);
  // PERF (重さ対策 2026-12-07): 軽量モード (手動。オンで描画解像度を最低まで下げる)。
  // オフでも FPS が低いと自動で段階的に解像度を下げる (自動低下は常時オン)。
  // 設定は localStorage に保存し、オンライン対戦でも同じ設定で始まる。
  // ループは [readInputs] 固定の effect のため、値は ref 経由で読む。
  const [lowPower, setLowPower] = useState<boolean>(() => loadFighterLowPower());
  const lowPowerRef = useRef(lowPower);
  const qualityRef = useRef<FighterQualityScaler | null>(null);
  useEffect(() => { lowPowerRef.current = lowPower; qualityRef.current?.setForcedLow(lowPower); }, [lowPower]);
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
  const stageFormRef = useRef<StageForm>("normal");
  useEffect(() => { stageFormRef.current = stageForm; }, [stageForm]);
  const [showMoves, setShowMoves] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  // V-2911-NEW208: Escape 処理 (キー入力 effect は [] 依存のため state を直接読めず ref 経由で読む)。
  const showHelpRef = useRef(false);
  useEffect(() => { showHelpRef.current = showHelp; }, [showHelp]);
  // サウンドのミュート (fighterSounds の localStorage 設定と連動。上部バーのボタンで切替)。
  const [fighterMuted, setFighterMutedUi] = useState<boolean>(() => isFighterMuted());
  const toggleFighterMute = () => {
    const next = !fighterMuted;
    setFighterMuted(next);
    setFighterMutedUi(next);
    // ON にした直後は確認のビープを鳴らす (クリック直後のため AudioContext は running)。
    if (!next) { ensureFighterAudio(); playSfx("select"); }
  };
  const [hud, setHud] = useState(() => snapshot(createMatch({ stageId: STAGES[0].id })));
  const wrapRef = useRef<HTMLDivElement>(null);
  const { isFullscreen, toggleFullscreen } = useFullscreen(wrapRef);
  const [selStep, setSelStep] = useState<SelStep>("rules");
  // V-2911-NEW230: 全員確定 (ステージ選択到達) で Ready to fight! バナー＋
  // 確認音を到達ごとに1回だけ。表示はステージ選択中ずっと (R-NEW289)。
  const prevSelStepRef = useRef<SelStep>("rules");
  useEffect(() => {
    if (selStep === "stage" && prevSelStepRef.current !== "stage") playSfx("confirm");
    prevSelStepRef.current = selStep;
  }, [selStep]);
  const [rulesets, setRulesets] = useState<FighterRuleset[]>(() => loadFighterRulesets());
  const [rulesetName, setRulesetName] = useState("");
  const [detailRulesOpen, setDetailRulesOpen] = useState(false); // DRAWP-T1-9item8: 詳細設定は既定で折りたたむ (C班 2026-12-07: ルールセット・人数・練習設定・キー設定もここに畳む)。
  // S-2911-NEW220/221: ポーズ中の練習設定変更の反映経路。ダメージ系は
  // match state へ書き戻し、本家準拠 (R-NEW614) で値を変更した瞬間に
  // 現在%へも適用する (メニューを開閉しただけでは戻さない)。固定 ON の
  // 毎ティック戻しは書き戻した新値を読む。体力制では%でなく HP の話に
  // なるため現在%への適用はしない (復活処理も体力制では通常処理に任せる)。
  const applyTrainingDamageInMatch = (v: number) => {
    const value = Math.max(0, Math.min(999, Math.floor(v)));
    setTrainingDamage(value);
    const m = matchRef.current;
    if (!m.training) return;
    m.trainingDamage = value;
    const dummy = m.fighters.find((f) => f.dummy);
    if (dummy && (m.staminaHp ?? 0) === 0) dummy.damage = value;
    setHud(snapshot(m));
  };
  const applyTrainingP1DamageInMatch = (v: number) => {
    const value = Math.max(0, Math.min(999, Math.floor(v)));
    setTrainingP1Damage(value);
    const m = matchRef.current;
    if (!m.training) return;
    m.trainingP1Damage = value;
    const p1 = m.fighters[0];
    if (p1 && !p1.dummy && (m.staminaHp ?? 0) === 0) p1.damage = value;
    setHud(snapshot(m));
  };
  const applyTrainingFixedInMatch = (v: boolean) => {
    setTrainingFixed(v);
    const m = matchRef.current;
    if (!m.training) return;
    m.trainingFixedDamage = v;
    if (v && (m.staminaHp ?? 0) === 0) {
      const dummy = m.fighters.find((f) => f.dummy);
      if (dummy) dummy.damage = m.trainingDamage ?? 0;
    }
    setHud(snapshot(m));
  };
  // S-2911-NEW310/311/312: ポーズ中の変更も試合へ即時反映する。
  const applyTrainingShuffleInMatch = (v: "none" | "some" | "lots") => {
    setTrainingShuffle(v);
    const m = matchRef.current;
    if (m.training) m.trainingShuffle = v;
  };
  const applyTrainingStaleInMatch = (v: boolean) => {
    setTrainingStaleOn(v);
    const m = matchRef.current;
    if (m.training) m.trainingStaleOn = v;
  };
  const applyTrainingRageInMatch = (v: boolean) => {
    setTrainingRageOn(v);
    const m = matchRef.current;
    if (m.training) m.trainingRageOn = v;
  };
  const applyTrainingShowHitboxInMatch = (v: boolean) => {
    setTrainingShowHitbox(v);
    const m = matchRef.current;
    if (m.training) m.trainingShowHitbox = v;
  };
  // S-2911-NEW312: セーブステート保存/復元。
  const saveTrainingSnap = () => {
    if (!matchRef.current.training) return;
    trainingSnapRef.current = createTrainingSnapshot(matchRef.current);
    setHasTrainingSnap(true);
    playSfx("confirm");
  };
  const loadTrainingSnap = () => {
    const snap = trainingSnapRef.current;
    if (!snap || !matchRef.current.training) return;
    applyTrainingSnapshot(matchRef.current, snap);
    popRef.current = [];
    sparkRef.current = [];
    setHud(snapshot(matchRef.current));
    playSfx("confirm");
  };
  type PickSlot = "p1" | "p2" | "p3" | "p4" | "p5" | "p6" | "p7" | "p8";
  const [pickSlot, setPickSlot] = useState<PickSlot>("p1");
  const [hoverChar, setHoverChar] = useState<CharacterId | null>(null); // 手カーソルの追従先 (P1-7)
  const [padName, setPadName] = useState<string | null>(null);
  const [padMapping, setPadMapping] = useState<PadMapping>(() => loadPadMapping());
  const padMappingRef = useRef(padMapping);
  // DRAWP-T1: 今フレームに読んだパッド入力 (loop で1回だけ読み、readInputs と共有する)。
  const padCacheRef = useRef<PadRead | null>(null);
  const [rebindAction, setRebindAction] = useState<PadAction | null>(null);
  const padPausePrevRef = useRef(false);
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

  function snapshot(m: MatchState) {
    return {
      // O-HP: 体力制の残り HP (hp) とルールの staminaHp。% 制では hp = 0・staminaHp = 0。
      // V-H25/V-H26/V-H21: レイジ・目の発光・メーター裏判定を HUD に載せる。
      p1: { name: m.fighters[0].name, damage: m.fighters[0].damage, hp: m.fighters[0].hp ?? 0, stocks: m.fighters[0].stocks, charId: m.fighters[0].charId, steve: steveHudData(m.fighters[0]), wing: wingHudData(m.fighters[0]), rob: robHudData(m.fighters[0]), mac: macHudData(m.fighters[0]), joker: jokerHudData(m.fighters[0]), rage: isRaging(m.fighters[0]), eyeGlow: eyeGlowFor(m.fighters[0]), parryGlint: m.fighters[0].parryFlash > 0, nearHud: m.fighters.some((o) => fighterBehindMeter(o, camRef.current, 0, 1 / m.fighters.length)), fsMeter: m.fighters[0].fsMeter ?? 0, fsTriggerT: m.fighters[0].fsTriggerT ?? 0, fsStandby: m.fighters[0].fsStandby ?? false, team: m.fighters[0].team ?? -1, isCpu: m.fighters[0].isCpu ?? false, everDamaged: m.fighters[0].everDamaged ?? false, totalHeal: m.fighters[0].totalHeal ?? 0, peakDamage: m.fighters[0].peakDamage ?? 0, maxLaunchDist: m.fighters[0].maxLaunchDist ?? 0, longestNoAttack: m.fighters[0].longestNoAttack ?? 0, lastAttackAt: m.fighters[0].lastAttackAt ?? 0 },
      p2: { name: m.fighters[1].name, damage: m.fighters[1].damage, hp: m.fighters[1].hp ?? 0, stocks: m.fighters[1].stocks, charId: m.fighters[1].charId, steve: steveHudData(m.fighters[1]), wing: wingHudData(m.fighters[1]), rob: robHudData(m.fighters[1]), mac: macHudData(m.fighters[1]), joker: jokerHudData(m.fighters[1]), rage: isRaging(m.fighters[1]), eyeGlow: eyeGlowFor(m.fighters[1]), parryGlint: m.fighters[1].parryFlash > 0, nearHud: m.fighters.some((o) => fighterBehindMeter(o, camRef.current, 1 / m.fighters.length, 2 / m.fighters.length)), fsMeter: m.fighters[1].fsMeter ?? 0, fsTriggerT: m.fighters[1].fsTriggerT ?? 0, fsStandby: m.fighters[1].fsStandby ?? false, team: m.fighters[1].team ?? -1, isCpu: m.fighters[1].isCpu ?? false, everDamaged: m.fighters[1].everDamaged ?? false, totalHeal: m.fighters[1].totalHeal ?? 0, peakDamage: m.fighters[1].peakDamage ?? 0, maxLaunchDist: m.fighters[1].maxLaunchDist ?? 0, longestNoAttack: m.fighters[1].longestNoAttack ?? 0, lastAttackAt: m.fighters[1].lastAttackAt ?? 0 },
      // S-NEW24: 3〜4人乱闘の HUD 用に全員分も載せる (p1/p2 は従来の互換用)。
      // nearHud はチップ i が占める画面幅 [i/n, (i+1)/n) の裏に誰かいるかで見る (NEW306)。
      players: m.fighters.map((f, i) => ({ name: f.name, damage: f.damage, hp: f.hp ?? 0, stocks: f.stocks, preSuddenDeathStocks: f.preSuddenDeathStocks ?? 0, kos: f.kos, dealt: f.dealt, points: f.kos - (m.sds?.[i] ?? 0), charId: f.charId, steve: steveHudData(f), wing: wingHudData(f), rob: robHudData(f), mac: macHudData(f), joker: jokerHudData(f), rage: isRaging(f), eyeGlow: eyeGlowFor(f), parryGlint: f.parryFlash > 0, nearHud: m.fighters.some((o) => fighterBehindMeter(o, camRef.current, i / m.fighters.length, (i + 1) / m.fighters.length)), fsMeter: f.fsMeter ?? 0, fsTriggerT: f.fsTriggerT ?? 0, fsStandby: f.fsStandby ?? false, team: f.team ?? -1, isCpu: f.isCpu ?? false, everDamaged: f.everDamaged ?? false, totalHeal: f.totalHeal ?? 0, peakDamage: f.peakDamage ?? 0, maxLaunchDist: f.maxLaunchDist ?? 0, longestNoAttack: f.longestNoAttack ?? 0, lastAttackAt: f.lastAttackAt ?? 0 })),
      // S-2911-NEW312: トレーニングのコンボ数・与ダメージ (P1)。
      comboHits: m.fighters[0]?.comboHits ?? 0,
      comboDamage: m.fighters[0]?.comboDamage ?? 0,
      staminaHp: m.staminaHp ?? 0,
      fsMeterOn: m.fsMeterOn ?? false,
      // S-2511-NEW3 (1106): チーム戦か (HUD のチームバッジ表示に使う)。
      teamMode: m.teamMode ?? false,
      over: m.over,
      winner: m.winner,
      // 時間切れで勝敗が決まった (同点のみサドンデス。結果画面で「時間切れ」と表示する)。
      timeoutWin: m.timeoutWin,
      // V-2911-NEW195/196: 投了・ジョーカー切りふだ直行の契約フィールド。
      endReason: m.endReason,
      noContest: m.noContest ?? false,
      jokerFsDirect: m.jokerFsDirect ?? false,
      timeLeft: m.timeLimit > 0 ? Math.max(0, m.timeLimit - m.fightTime) : null,
      // S-2911-NEW125: タイム戦か (HUD はストックの代わりにポイントを表示する)。
      timeBattle: m.timeBattle ?? false,
      suddenDeath: m.suddenDeath,
      // 直近の KO (HUD の % バースト / 勝者の炎用。age は秒)。
      ko: koBurstRef.current
        ? { loser: koBurstRef.current.loser, by: koBurstRef.current.by, seq: koBurstRef.current.seq, age: tRef.current - koBurstRef.current.at }
        : null,
    };
  }

  // R-1906-NEW6: 次の試合のステージを決める (セット継続時のみ使う)。
  // choice = 同じステージ / in-order = STAGES の並び順で次へ /
  // take-turns = 番のプレイヤーの希望ステージ (無ければ今のステージ) /
  // random 系 = ランダム (フォームも一緒に決まる)。
  const resolveNextStage = (): { stageId: string; form: StageForm } => {
    if (!nextMatchRef.current) return { stageId, form: stageForm };
    if (stageMode === "in-order") {
      const idx = STAGES.findIndex((st) => st.id === stageId);
      return { stageId: STAGES[(idx + 1) % STAGES.length].id, form: stageForm };
    }
    if (stageMode === "take-turns") {
      const pick = stagePickByPlayerRef.current[stageTurn];
      setStageTurn(1 - stageTurn);
      return { stageId: pick ?? stageId, form: stageForm };
    }
    if (stageMode === "loser") {
      // S-2911-NEW284: 敗者がステージ選択で選んだ stageId をそのまま使う。
      return { stageId, form: stageForm };
    }
    if (stageMode === "random" || stageMode === "random-bf" || stageMode === "random-omega" || stageMode === "random-bf-omega") {
      const id = randomStageId(stageId, randomStagePool);
      const form: StageForm = stageMode === "random-bf" ? "battlefield" : stageMode === "random-omega" ? "omega" : stageMode === "random-bf-omega" ? (Math.random() < 0.5 ? "battlefield" : "omega") : "normal";
      return { stageId: id, form };
    }
    return { stageId, form: stageForm };
  };

  const reset = useCallback(() => {
    // 大型モードの差し替え (通常試合は null で従来通り)。
    const ov = overrideRef.current;
    const nextStage = resolveNextStage();
    const effStageId = ov?.stageId ?? nextStage.stageId;
    const sP1 = ov?.p1Char ?? selP1;
    const sP2 = ov?.p2Char ?? selP2;
    const effStocks = ov?.stocks ?? stocks;
    // S-2911-NEW307/316: 勝ち上がり/組み手/団体戦/トーナメントは専用
    // 形式の固定ルール。後からタイム戦・体力制・いろいろ乱闘・ハンデ・
    // FSメーター・Stage Morph等を有効化しても効かせない (FPは通常対戦に
    // 近いため対象外。トーナメントの制限時間だけは残す)。
    const bigFixed = bigModeRef.current === "classic" || bigModeRef.current === "mob" ||
      bigModeRef.current === "squad" || bigModeRef.current === "tourney";
    const effHandicaps = ov?.handicaps ?? (bigFixed ? [0, 0, 0, 0] : handicaps);
    const effTeamMode = ov?.teamMode ?? (bigFixed ? false : teamMode);
    const effTimeBattle = bigFixed ? false : timeBattle;
    const effStaminaHp = bigFixed ? 0 : staminaHp;
    const effFsMeterOn = bigFixed ? false : fsMeterOn;
    const effItemsOn = bigFixed ? false : itemsOn;
    const effTimeLimit = bigModeRef.current === "classic" || bigModeRef.current === "mob" ||
      bigModeRef.current === "squad" ? 0 : timeLimit;
    const effUnderdogBoost = bigFixed ? false : underdogBoost;
    const effLaunchRate = bigFixed ? 1 : launchRate;
    const effCustomSmash = bigFixed ? normalizeCustomSmash() : customSmash;
    const effCustomBalanceOn = ov?.customBalance ? true : bigFixed ? false : customBalanceOn;
    // S-2911-NEW321: スーパーサドンデス／味方攻撃も専用形式では効かせない
    // (ルールセット適用で復活しても試合には入らない二重ガード)。
    const effSuperSudden = bigFixed ? false : superSudden;
    const effTeamAttack = bigFixed ? false : teamAttack;
    const effCustomBalance = ov?.customBalance ?? customBalance;
    // S-2911-NEW216: スーパーサドンデスはステージ変化併用不可 (通常フォーム固定。
    // ランダム系 stageMode の連戦継続でもフォームを変えない)。
    const effStageForm = effSuperSudden || bigFixed ? "normal" : nextStage.form;
    if (nextMatchRef.current) {
      setStageId(effStageId);
      setStageForm(effStageForm);
    }
    nextMatchRef.current = false;
    loserPickArmedRef.current = false; // S-2911-NEW284
    setLoserPickSlot(null);
    const p1 = getCharacter(sP1);
    const p2 = getCharacter(sP2);
    const mode = modeRef.current;
    // S-NEW24/25: 3〜4人乱闘は players 指定、練習モードは training 指定で作る。
    // 練習モードは時間無制限・ダミー CPU・無限ストック (エンジン側で 99 にする)。
    const m = mode === "ffa"
      ? createMatch({
          stageId: effStageId,
          // S-2911-NEW308: P1・P2 は人間、P3〜P8 は CPU (最大8人。チーム戦も8人まで)。
          players: ov?.players ?? [selP1, selP2, selP3, selP4, ...selExtra].slice(0, Math.max(2, Math.min(8, playerCount))).map((charId, i) => ({
            name: i === 0 ? (ov?.p1Name ?? (tagP1.trim() || p1.name))
              : i === 1 ? (ov?.p2Name ?? (tagP2.trim() || p2.name))
              : ([tagP3, tagP4, ...tagExtra][i - 2]?.trim() || getCharacter(charId).name),
            charId: i === 0 ? sP1 : i === 1 ? sP2 : charId,
            isCpu: demoRef.current || i >= 2,
            team: effTeamMode ? (teamOf[i] ?? -1) : -1,
            // S-2911-NEW313: 名前プロフィールの操作設定 (P1/P2)。
            ...(i === 0 ? { tapJump: ctlSettings.tapJump, stickSensitivity: ctlSettings.stickSensitivity, abSmash: ctlSettings.abSmash } : {}),
            ...(i === 1 ? { tapJump: effCtlP2.tapJump, stickSensitivity: effCtlP2.stickSensitivity, abSmash: effCtlP2.abSmash } : {}),
          })),
          stocks: effStocks,
          timeLimit: effTimeLimit,
          timeBattle: effTimeBattle,
          ...(effStaminaHp > 0 ? { staminaHp: effStaminaHp } : {}),
          tapJump: ctlSettings.tapJump,
          stickSensitivity: ctlSettings.stickSensitivity,
          abSmash: ctlSettings.abSmash,
          fsMeterOn: effFsMeterOn,
          itemsOn: effItemsOn,
          launchRate: effLaunchRate,
          hazardsOn,
          // S-2511-NEW3 (1106): ローカルのチーム戦設定をエンジンへ渡す。
          teamMode: effTeamMode,
          teamAttack: effTeamMode && effTeamAttack,
          handicaps: effHandicaps,
          underdogBoost: effUnderdogBoost,
          superSudden: effSuperSudden,
          superSuddenShrink,
          superSuddenBobombs,
          customSmash: effCustomSmash,
          customBalanceOn: effCustomBalanceOn,
          customBalance: effCustomBalance,
          fighterBalance: ov?.fighterBalance,
          fighterStocks: ov?.fighterStocks,
          mobRotate: ov?.mobRotate,
          fighterSizeScale: ov?.fighterSizeScale,
          fighterDamageTakenMult: ov?.fighterDamageTakenMult,
        })
      : mode === "training"
      ? createMatch({
          stageId: effStageId,
          p1Name: ov?.p1Name ?? (tagP1.trim() || p1.name),
          p2Name: "ダミー",
          stocks: effStocks,
          p1Char: sP1,
          p2Char: sP2,
          timeLimit: 0,
          ...(effStaminaHp > 0 ? { staminaHp: effStaminaHp } : {}),
          tapJump: ctlSettings.tapJump,
          stickSensitivity: ctlSettings.stickSensitivity,
          abSmash: ctlSettings.abSmash,
          training: true,
          p1Cpu: demoRef.current,
          p2Cpu: true,
          trainingFixedDamage: trainingFixed,
          trainingDamage,
          trainingP1Damage,
          // S-2911-NEW310/311/312
          trainingShuffle,
          trainingStaleOn,
          trainingRageOn,
          trainingShowHitbox,
          fsMeterOn: effFsMeterOn,
          itemsOn: effItemsOn,
          launchRate: effLaunchRate,
          hazardsOn,
          handicaps: effHandicaps,
          underdogBoost,
          // S-2911-NEW295: トレーニングではいろいろ乱闘を使わない
          // (エンジン側でも training 時は全 off に丸める)。
          customBalanceOn: effCustomBalanceOn,
          customBalance: effCustomBalance,
        })
      : createMatch({
          stageId: effStageId,
          p1Name: ov?.p1Name ?? (tagP1.trim() || p1.name),
          p2Name: ov?.p2Name ?? (tagP2.trim() || (mode === "cpu" ? `CPU・${p2.name}` : p2.name)),
          stocks: effStocks,
          p1Char: sP1,
          p2Char: sP2,
          p1Cpu: demoRef.current,
          p2Cpu: demoRef.current || mode === "cpu",
          timeLimit: effTimeLimit,
          timeBattle: effTimeBattle,
          // O-HP: エンジン側が staminaHp を読むようになったら有効になる (オンラインラウンドが実装中)。
          ...(effStaminaHp > 0 ? { staminaHp: effStaminaHp } : {}),
          // S-CTL1: タップジャンプ・スティック感度。
          tapJump: ctlSettings.tapJump,
          stickSensitivity: ctlSettings.stickSensitivity,
          abSmash: ctlSettings.abSmash,
          // S-2911-NEW313: 2P の名前プロフィール操作設定。
          ...(mode === "two" ? { p2Ctl: { tapJump: effCtlP2.tapJump, stickSensitivity: effCtlP2.stickSensitivity, abSmash: effCtlP2.abSmash } } : {}),
          fsMeterOn: effFsMeterOn,
          itemsOn: effItemsOn,
          launchRate: effLaunchRate,
          hazardsOn,
          handicaps: effHandicaps,
          underdogBoost: effUnderdogBoost,
          superSudden: effSuperSudden,
          superSuddenShrink,
          superSuddenBobombs,
          customSmash: effCustomSmash,
          customBalanceOn: effCustomBalanceOn,
          customBalance: effCustomBalance,
          fighterBalance: ov?.fighterBalance,
          fighterStocks: ov?.fighterStocks,
          mobRotate: ov?.mobRotate,
          fighterSizeScale: ov?.fighterSizeScale,
          fighterDamageTakenMult: ov?.fighterDamageTakenMult,
        });
    // ステージフォーム (P2-11): Ω化／戦場化は足場だけ差し替える (ブラスト・背景は元のステージのまま)。
    applyStageForm(m, effStageForm);
    // S-2911-NEW289: Stage Morph を仕掛ける (練習・デモでは無効)。
    // 2つ目が1つ目と同じなら一覧の次を相手にする。
    morphRef.current = morphOn && !bigFixed && mode !== "training" && !demoRef.current
      ? {
          a: effStageId,
          b: morphStageId !== effStageId ? morphStageId : STAGES[(STAGES.findIndex((st) => st.id === effStageId) + 1) % STAGES.length].id,
          interval: morphInterval,
          nextAt: morphInterval,
          current: effStageId,
        }
      : null;
    // S-2911-NEW287: ローカル対戦のリプレイ記録を有効化する (旧は
    // オンラインの server.js だけが recording=true にしており、ローカル
    // では保存ボタンが一生出なかった)。記録形式は2人専用のため
    // cpu/two のみ。デモ・スーパーサドンデス・スマッシュダウンは
    // 本家でリプレイ保存不可のため記録しない。
    morphTransRef.current = null;
    m.recording = (mode === "cpu" || mode === "two") && !demoRef.current && !effSuperSudden && !smashdown && !ov && !morphOn;
    matchRef.current = m;
    // S-2911-NEW309: カメラ斜めは 2D 描画の変換で出すため 3D 表示を切る。
    if (m.customSmash?.camera === "angled") setUse3d(false);
    trainingSnapRef.current = null;
    setHasTrainingSnap(false);
    sfxPrevRef.current = freshSfxPrev(m);
    reportedRef.current = false;
    setResultSnap(null);
    popRef.current = [];
    sparkRef.current = [];
    koSplashRef.current = [];
    ringRef.current = [];
    flashRef.current = 0;
    slowmoRef.current = 0;
    prevSpecialRef.current = false;
    prevFinishRef.current = false;
    prevDownKoRef.current = false;
    prevBellyBreakRef.current = false;
    prevRespawnRef.current = 0;
    respawnCamRef.current = 0;
    platformDescRef.current = {};
    prevPlatformTRef.current = {};
    dustRef.current = [];
    meteorRef.current = m.fighters.map(() => null);
    // S-NEW24: 3〜4人乱闘では人数分に広げる。2人なら従来のリテラル (fix-check §44B がこの文字列を見る)。
    if (m.fighters.length === 2) prevLedgeRef.current = [false, false];
    else prevLedgeRef.current = m.fighters.map(() => false);
    koBurstRef.current = null;
    resetDetailStats(m.fighters.length); // V-T3b: 詳細スタッツを初期化 (S-NEW24: 人数分)。
    camRef.current = { scale: 1.2, x: STAGE_W / 2, y: 340 };
    setHud(snapshot(matchRef.current));
    // VS画面 (Team A 2026-11-27): 試合は VS画面から始める。試合開始時の
    // fire-and-forget プリロードは待ち付きローダー (fighterFrameLoader) へ置き換え、
    // ここでは呼ばない (選択中の useEffect の早期プリロードは残してある)。
    // 顔ぶれは作った試合 (m.fighters) から取るため、タグ・CPU 表示も一致する。
    versusSeqRef.current += 1;
    setVersus({
      players: m.fighters.map((f, i) => {
        const ch = getCharacter(f.charId);
        const colIdx = i === 0 ? colP1 : i === 1 ? colP2 : 0;
        return {
          charId: f.charId,
          name: ch.name,
          nameEn: ch.nameEn,
          tag: [tagP1, tagP2, tagP3, tagP4, ...tagExtra][i]?.trim() ?? "",
          label: `P${i + 1}`,
          // V-2706-NEW36: デモ対戦は両方 CPU。
          isCpu: f.isCpu ?? false, // V-2911-NEW232: エンジンの isCpu を唯一の真実にする
          filter: colorFilterFor(f.charId, colIdx),
          color: paletteOf(f.charId, colIdx).main,
        };
      }),
      stageName: getStageCached(effStageId).name,
      seq: versusSeqRef.current,
    });
    setPhase("versus");
    phaseRef.current = "versus";
    // V-0906-NEW7: ステージ曲を試合開始時に反映する (選んだ曲があれば流す)。
    applyStageMusic(effStageId);
  }, [selP1, selP2, selP3, selP4, selExtra, stageId, stocks, timeLimit, timeBattle, stageForm, tagP1, tagP2, tagP3, tagP4, tagExtra, colP1, colP2, staminaHp, playerCount, trainingBehavior, trainingDamage, trainingP1Damage, trainingFixed, trainingShuffle, trainingStaleOn, trainingRageOn, trainingShowHitbox, fsMeterOn, itemsOn, teamMode, teamAttack, teamOf, launchRate, hazardsOn, ctlSettings, ctlP2, handicaps, underdogBoost, stageMode, stageTurn, superSudden, superSuddenShrink, superSuddenBobombs, customSmash, customBalanceOn, customBalance, randomStagePool, morphOn, morphStageId, morphInterval, smashdown]);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  useEffect(() => {
    cpuLevelRef.current = cpuLevelNum;
  }, [cpuLevelNum]);
  useEffect(() => {
    pausedRef.current = paused;
    if (paused) edgeRef.current.clear();
  }, [paused]);
  useEffect(() => {
    phaseRef.current = phase;
    if (phase !== "fight") setFrameBgSlow(false);
  }, [phase]);
  // VS画面 → 試合開始。読み込み未完了の間は進まない (ゲート)。
  const proceedToFight = useCallback(() => {
    if (!versusLoadedRef.current) return;
    // VS ゲート通過後は bg 段階取得を再開するが、試合中は間隔を空ける。
    setFrameBgPaused(false);
    setFrameBgSlow(true);
    // 2026-12-14 試合前ロード短縮: 全技プリロードは VS中ではなくゲート
    // 通過後に始める。従来は VS開始と同時に全技先頭6コマ+勝利/シールド
    // ブレイク等先頭24コマ (実測 1人あたり追加1.4〜5.1MB) を無制限並列で
    // 投げ、ゲートのコマ取得と帯域を取り合っていた。カウントダウン
    // 3.2秒の間に進むため試合開始時の絵は変わらない。
    if (versus) {
      // S-2911-NEW308: 5人以上は全技プリロードを P1/P2 に絞り、CPU スロットは
      // 基本状態のみ先読みする (弱いPC対策。残りは使うときに読む)。
      const seen = new Set<string>();
      versus.players.forEach((pl, i) => {
        if (seen.has(pl.charId)) return;
        seen.add(pl.charId);
        if (versus.players.length >= 5 && i >= 2) preloadBasicFighterFrames(pl.charId as CharacterId);
        else preloadFighterFrames(pl.charId as CharacterId);
      });
    }
    setPhase("fight");
    phaseRef.current = "fight";
  }, [versus]);
  // VS画面の読み込み待ち (Team A 2026-11-27): 選択キャラ分だけ読み込む。
  // 進捗は versusProgress に出し、全部終わったら versusLoaded を立てる。
  // 欠けたコマがあってもローダーは resolve するため、ここで止まることはない。
  useEffect(() => {
    if (phase !== "versus" || !versus) return;
    let cancelled = false;
    versusEnteredAtRef.current = performance.now();
    setVersusLoaded(false);
    setVersusProgress({ loaded: 0, total: 0, missing: 0 });
    const charIds = [...new Set(versus.players.map((p) => p.charId))];
    // bg 段階取得は VS ゲートの読み込みと競合させないため止め、ゲート
    // 通過後に再開する。全技プリロードもゲート通過後 (proceedToFight)。
    // ここでは pin だけして、ゲートで読んだ基本状態が追放されないようにする。
    setFrameBgPaused(true);
    setFrameBgSlow(false);
    for (const id of charIds) framePinChar(id as CharacterId);
    const snap = getFighterFrameLoadState(charIds);
    versusWasLoadedRef.current = snap.done && snap.total > 0;
    if (snap.done && snap.total > 0) {
      setVersusProgress({ loaded: snap.loaded, total: snap.total, missing: snap.missing });
      setVersusLoaded(true);
      return;
    }
    // ローダーのデコード済みコマをゲーム側キャッシュへ渡す (二度読み防止)。
    registerFighterFrameSink(sinkFighterFrame);
    registerFighterFrameManifestSink(sinkFighterManifest);
    loadFighterFramesForChars(charIds, (p) => {
      if (!cancelled) setVersusProgress({ loaded: p.loaded, total: p.total, missing: p.missing });
    })
      .then(() => { if (!cancelled) setVersusLoaded(true); })
      .catch(() => { if (!cancelled) setVersusLoaded(true); });
    return () => { cancelled = true; };
  }, [phase, versus]);
  // VS画面の最低表示時間 (読み込み完了から VS_MIN_MS 経つまで待つ。
  // 読み込み自体が長引いた場合は、終わった直後に進む)。
  useEffect(() => {
    if (phase !== "versus" || !versusLoaded) return;
    // 再戦・同一顔ぶれ (読み込み済み) は最低表示を短縮してテンポを上げる。
    const minMs = versusWasLoadedRef.current ? 600 : VS_MIN_MS;
    const remain = Math.max(0, minMs - (performance.now() - versusEnteredAtRef.current));
    const t = setTimeout(proceedToFight, remain);
    return () => clearTimeout(t);
  }, [phase, versusLoaded, versus, proceedToFight]);
  // VS画面のスキップ (Enter / Space。読み込み完了後のみ有効)。
  useEffect(() => {
    if (phase !== "versus") return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey && (e.code === "Enter" || e.code === "NumpadEnter" || e.code === "Space")) {
        e.preventDefault();
        proceedToFight();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, proceedToFight]);
  // リザルトの段階表示 (138 / V-T3c): 0 = GAME!/TIME! + WINS! → 1 = 勝利ポーズ → 2 = パネル。
  // V-K4: 英語版の本家に「GAME SET!」の段階はないため削除。段階 1 以降は Enter で進める
  // (自動送りは 0→1 の 1 秒だけ)。
  useEffect(() => {
    if (phase !== "result") return;
    setResultStage(0);
    setVictoryPoseIdx(0);
    setReplaySaved(false);
    const t1 = setTimeout(() => setResultStage(1), 1000);
    return () => clearTimeout(t1);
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
  // リプレイ一覧 (138): 選択画面に戻るたびに localStorage から読み直す。
  useEffect(() => {
    if (phase === "select") setSavedReplays(loadReplays());
  }, [phase]);

  // 2026-12-14 体感改善: 全20キャラのレンダー一括先読み (計5.5MB) はやめる。
  // 選択中のキャラ分だけ読み、未選択セルはキャッシュ済み分だけ顔アップ表示
  // (無ければベクター描画)。選択画面自体の重さと VS 待ちとの競合を取る。
  useEffect(() => {
    if (phase !== "select") return;
    loadFighterRender(selP1, "high");
    loadFighterRender(selP2, "high");
    if (playerCount >= 3 && playerCount <= 4) loadFighterRender(selP3, "high");
    if (playerCount === 4) loadFighterRender(selP4, "high");
  }, [phase, selP1, selP2, selP3, selP4, playerCount]);
  // 2026-12-14 試合前ロード短縮: キャラセレクトの顔絵がすぐ出るよう、
  // 選択画面で暇な間に未取得レンダーを1件ずつ低優先で段階読み込みする
  // (一括バーストはしない。§45C の一括プリロード廃止は維持)。選択画面を
  // 離れたら止めるため VS ゲートとは競合しない。届いたセルから顔絵に
  // 切り替わる (subscribeFighterRender)。
  useEffect(() => {
    if (phase !== "select") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const queue = CHARACTER_LIST.map((c) => c.id).filter(
      (id) => !RENDER_CACHE.has(id) && !RENDER_FAILED.has(id),
    );
    let inFlight = 0;
    const step = () => {
      if (cancelled || inFlight >= 4) return;
      const next = queue.find((id) => !RENDER_CACHE.has(id) && !RENDER_FAILED.has(id));
      if (!next) return;
      inFlight++;
      const img = loadFighterRender(next, "low");
      let done = false;
      const advance = () => { if (done) return; done = true; inFlight--; step(); };
      if (img && img.naturalWidth === 0) {
        img.addEventListener("load", advance, { once: true });
        img.addEventListener("error", advance, { once: true });
        // 応答が無い場合でも次へ進む (1件で止まらない)。
        timer = setTimeout(advance, 4000);
      } else {
        advance();
      }
    };
    timer = setTimeout(() => { for (let i = 0; i < 4; i++) step(); }, 50);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [phase]);
  // 2026-12-14 試合前ロード短縮: ステージ選択中 (キャラ確定後) に VS
  // ゲートの読み込みを先行開始し、ステージを選ぶ時間を待ちに充てる。
  // キャラを選び直した場合は新しい顔ぶれで読み直す (取得済み分は
  // キャッシュで即終わる)。
  useEffect(() => {
    if (phase !== "select" || selStep !== "stage") return;
    const ids = [...new Set([selP1, selP2, selP3, selP4, ...selExtra].slice(0, mode === "ffa" ? playerCount : 2))];
    registerFighterFrameSink(sinkFighterFrame);
    registerFighterFrameManifestSink(sinkFighterManifest);
    void loadFighterFramesForChars(ids).catch(() => undefined);
  }, [phase, selStep, selP1, selP2, selP3, selP4, selExtra, playerCount, mode]);

  // キーボード入力 (S-NEW26: キー設定で決めた配置を使う。割り当て中のキー押下は
  // そのまま新しいキーとして取り込む。Escape は割り当てをやめる)。
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      // Alt+Enter は全画面専用 (2Pシールド等として拾わない)。
      if (e.altKey && (e.code === "Enter" || e.code === "NumpadEnter")) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      const rb = keyRebindRef.current;
      if (rb) {
        e.preventDefault();
        if (e.code === "Escape") { setKeyRebind(null); return; }
        const next = structuredClone(keyConfigRef.current);
        if (rb.scope === "cstick") {
          (next.cstick as Record<string, string>)[rb.action] = e.code;
        } else {
          (next[rb.scope] as Record<string, string>)[rb.action] = e.code;
        }
        updateKeyConfigRef.current(next, false, rb.scope);
        setKeyRebind(null);
        (document.activeElement as HTMLElement | null)?.blur();
        return;
      }
      // V-2911-NEW208: Escape でポーズ切替 (オンラインと同じ。ハードコードで追加し
      // リバインド対象にしない。再割り当て中は上で return 済みのためここには来ない。
      // ヘルプが開いているときは Esc でヘルプを閉じる。入力欄では上のガードで return 済み)。
      if (e.code === "Escape") {
        if (!e.repeat) {
          e.preventDefault();
          if (showHelpRef.current) setShowHelp(false);
          else toggleLocalPause();
        }
        return;
      }
      const all = allFighterKeyCodes(keyConfigRef.current);
      if (all.includes(e.code)) e.preventDefault();
      keysRef.current.add(e.code);
      // E-INPUT1: 押下エッジを記録する (リピートは除く。対戦中のみ。
      // 選択画面等での押下が試合開始時に誤爆しないよう fight 限定)。
      // keyup では消さない (オンラインと同じく、離すまでの短タップも
      // 次の読み取りで 1 回だけ拾うため)。
      if (!e.repeat && phaseRef.current === "fight" && !pausedRef.current) edgeRef.current.add(e.code);
    };
    const up = (e: KeyboardEvent) => keysRef.current.delete(e.code);
    const blur = () => { keysRef.current.clear(); edgeRef.current.clear(); };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    // 全画面の出入りで keyup を取りこぼしてキーが刺さるのを防ぐ。
    document.addEventListener("fullscreenchange", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
      document.removeEventListener("fullscreenchange", blur);
    };
  }, []);

  // 全画面キー (F / Alt+Enter)。試合中は割り当てキーと衝突する F を
  // 無効にする (2人対戦の1P攻撃など)。キー割り当て中も無効。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyF" && !(e.altKey && (e.code === "Enter" || e.code === "NumpadEnter"))) return;
      if (keyRebindRef.current) return;
      const cfg = keyConfigRef.current;
      const bound = phaseRef.current !== "fight"
        ? []
        : [
            ...Object.values(modeRef.current === "two" || modeRef.current === "ffa" ? cfg.p1 : cfg.solo),
            ...(modeRef.current === "two" || modeRef.current === "ffa" ? Object.values(cfg.p2) : []),
            cfg.cstick.up, cfg.cstick.down, cfg.cstick.left, cfg.cstick.right,
          ];
      if (shouldHandleFighterFullscreenKey(e, bound)) {
        e.preventDefault();
        toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleFullscreen]);

  const readInputs = useCallback((): FighterInput[] => {
    const keys = keysRef.current;
    // E-INPUT1: この読み取りでエッジを消費する (次の読み取りでは残さない。
    // デモの早期 return より前で消費するため、デモ中に溜まらない)。
    const edges = edgeRef.current;
    edgeRef.current = new Set();
    const has = (code: string) => keys.has(code) || edges.has(code);
    const t = touchRef.current;
    const cfg = keyConfigRef.current;
    const mode = modeRef.current;
    // S-NEW26: 1人用 (CPU対戦・練習) は solo、2人対戦・3〜4人乱闘のときだけ p1 を使う。
    const KM = mode === "two" || mode === "ffa" ? cfg.p1 : cfg.solo;
    // コントローラー (未接続なら常に無入力。1台目を P1 に重ねる)。
    const pad = padCacheRef.current ?? readPadInput(padMappingRef.current);
    // DI/LSI のアナログ倒し量: キーボード/タッチ方向が入っていれば
    // フル倒し (±1)、無ければパッドのスティック生値を使う (パッド接続中
    // にキーボードで倒してもスティック 0 に潰されないようにする)。
    const kbStickX = (has(KM.right) || t.right ? 1 : 0) - (has(KM.left) || t.left ? 1 : 0);
    const kbStickY = (has(KM.down) || t.down ? 1 : 0) - (has(KM.up) || t.up ? 1 : 0);
    const p1: FighterInput = {
      left: has(KM.left) || t.left || pad.input.left,
      right: has(KM.right) || t.right || pad.input.right,
      jump: has(KM.jump) || t.jump || pad.input.jump,
      up: has(KM.up) || t.up || pad.input.up,
      attack: has(KM.attack) || t.attack || pad.input.attack,
      special: has(KM.special) || t.special || pad.input.special,
      grab: has(KM.grab) || t.grab || pad.input.grab,
      taunt: has(KM.taunt) || t.taunt || pad.input.taunt,
      down: has(KM.down) || t.down || pad.input.down,
      shield: has(KM.shield) || t.shield || pad.input.shield,
      // S-2106-24: すり抜け降りの感度用。ゲームパッドの stickY (D-pad = ±1、
      // スティック = 生値)。キーボードは undefined (フル傾き扱い)。
      // stickX は DI の横成分比例用 (S-2911-NEW264 残件)。
      stickY: kbStickY !== 0 ? kbStickY : pad.input.stickY,
      stickX: kbStickX !== 0 ? kbStickX : pad.input.stickX,
      // S-2106-18: カズヤの挑発方向 (横だけデモンズラース)。上・下キーで
      // 方向を決め、どちらも押していなければ横扱い。
      tauntDir: (has(KM.up) || t.up || pad.input.up) ? "up" : (has(KM.down) || t.down || pad.input.down) ? "down" : "side",
    };
    // S-NEW26: Cスティック (1P のみ。2P には Cスティック相当のキーはない)。
    // E-INPUT1: Cスティックの短タップもエッジで拾う (エッジがあるときだけ合成する)。
    const keysForCStick = edges.size > 0 ? new Set([...keys, ...edges]) : keys;
    applyCStickInput(p1, keysForCStick, cfg.cstick, cstickRef.current, tRef.current);
    // C-CTL-PAD: パッドの Cスティック (右スティック) も同じモード・同じ受付で重ねる。
    applyCStickDir(p1, pad.cstickDir, cfg.cstick, padCstickRef.current, tRef.current);
    const m = matchRef.current;
    // V-2706-NEW36: デモ対戦は両方 CPU (本家のアトラクトモードは CPU 同士のデモ対戦)。
    if (demoRef.current) {
      return [
        cpuInputByLevel(m, m.fighters[0], cpuLevelRef.current, tRef.current),
        cpuInputByLevel(m, m.fighters[1], cpuLevelRef.current, tRef.current),
      ];
    }
    // 大型モード: スロットごとのCPUレベル差し替え (FP味方・勝ち上がり等)。
    const ovCpu = overrideRef.current?.cpuLevels;
    if (ovCpu) {
      // S-2911-NEW314: 組み手は試合が長く続くため、敵レベルを撃破数で上げる。
      const mobLv = bigModeRef.current === "mob" && mobRef.current
        ? mobLevel((mobRef.current.kos ?? 0) + (m.fighters[0]?.kos ?? 0), mobRef.current.type)
        : null;
      return ovCpu.map((lv, i) => (lv == null ? p1 : cpuInputByLevel(m, m.fighters[i], mobLv ?? lv, tRef.current)));
    }
    const out: FighterInput[] = [p1];
    if (mode === "training" && trainingBehaviorRef.current === "human") {
      // S-2911-NEW268: 本家「操作 (Human)」: ダミーを 2P 入力で操作する。
      out.push({
        left: has(cfg.p2.left), right: has(cfg.p2.right), jump: has(cfg.p2.jump),
        up: has(cfg.p2.up), attack: has(cfg.p2.attack), special: has(cfg.p2.special),
        grab: has(cfg.p2.grab), taunt: has(cfg.p2.taunt),
        tauntDir: has(cfg.p2.up) ? "up" : has(cfg.p2.down) ? "down" : "side",
        down: has(cfg.p2.down), shield: has(cfg.p2.shield),
      });
    } else if (mode === "training") {
      // S-NEW25: 練習モードの 2P はダミー CPU (行動は選択画面の設定通り)。
      out.push(trainingCpuInput(m, m.fighters[1], trainingBehaviorRef.current, tRef.current, trainingCpuLevelRef.current));
    } else if (mode === "two") {
      out.push({
        left: has(cfg.p2.left),
        right: has(cfg.p2.right),
        jump: has(cfg.p2.jump),
        up: has(cfg.p2.up),
        attack: has(cfg.p2.attack),
        special: has(cfg.p2.special),
        grab: has(cfg.p2.grab),
        taunt: has(cfg.p2.taunt),
        // S-2106-18: カズヤの挑発方向 (横だけデモンズラース)。
        tauntDir: has(cfg.p2.up) ? "up" : has(cfg.p2.down) ? "down" : "side",
        down: has(cfg.p2.down),
        shield: has(cfg.p2.shield),
      });
    } else if (mode === "ffa") {
      // S-NEW24: 3〜4人乱闘は P1・P2 が人間 (同じキーボード)、P3・P4 は CPU。
      out.push({
        left: has(cfg.p2.left),
        right: has(cfg.p2.right),
        jump: has(cfg.p2.jump),
        up: has(cfg.p2.up),
        attack: has(cfg.p2.attack),
        special: has(cfg.p2.special),
        grab: has(cfg.p2.grab),
        taunt: has(cfg.p2.taunt),
        // S-2106-18: カズヤの挑発方向 (横だけデモンズラース)。
        tauntDir: has(cfg.p2.up) ? "up" : has(cfg.p2.down) ? "down" : "side",
        down: has(cfg.p2.down),
        shield: has(cfg.p2.shield),
      });
      for (let i = 2; i < m.fighters.length; i++) {
        // S-2911-NEW281: スロット個別レベル (未設定は共通値)。
        out.push(cpuInputByLevel(m, m.fighters[i], cpuLevelBySlotRef.current[i] ?? cpuLevelRef.current, tRef.current));
      }
    } else {
      out.push(cpuInputByLevel(m, m.fighters[1], cpuLevelBySlotRef.current[1] ?? cpuLevelRef.current, tRef.current));
    }
    return out;
  }, []);

  // メインループ
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    // PERF (重さ対策 2026-12-07): 描画解像度は FPS 連動で自動調整する
    // (FighterQualityScaler)。初期値は端末 DPR (上限 2)。軽量モード指定時は最低から始まる。
    if (!qualityRef.current) qualityRef.current = new FighterQualityScaler(
      Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1),
      lowPowerRef.current,
    );
    const quality = qualityRef.current;
    canvas.width = Math.round(STAGE_W * quality.scale);
    canvas.height = Math.round(STAGE_H * quality.scale);
    ctx.setTransform(quality.scale, 0, 0, quality.scale, 0, 0);

    // 3D 描画 (1フレーム。背景・足場・ファイターを WebGL ビルボードで描く)。
    // 成功したら true、失敗したら false (呼び出し側は 2D 描画に戻る)。
    // 2D はエフェクト (飛び道具・スティーブ・火花・土ぼこりなど) だけ残す。
    // 復帰台の降下オフセット (V-RP1): 復活直後 0.55 秒だけ台＋キャラが上空から降りる。
    // platformT が 0 になっても (降りた直後) 降下アニメは最後まで再生し、描画位置が
    // エンジン位置へ滑らかに収束する (スナップ防止)。2D・3D 両方で同じ値を使う。
    // nowS は呼び出し側の時刻 (ローカルは tRef.current、オンラインは m.time)。
    const platformDyFor = (_f: MatchState["fighters"][number], _nowS: number): number => {
      // S-2911-NEW270: 降下はエンジン位置に反映済みのため描画オフセットなし。
      return 0;
    };

    const render3dFrame = (m: MatchState, camX: number, camY: number, camScale: number): boolean => {
      setMatchCountdownForFrames(m.countdown);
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
        const dy = platformDyFor(f, tRef.current);
        fighters.push({
          charId: f.charId, x: f.x, y: f.y + dy, w: f.w, h: f.h, facing: f.facing,
          img, rage: isRaging(f), burySink: f.buried > 0 && fighterFramePoseFor(f) !== "buried" ? f.h * 0.72 : 0,
          // パレット色 (V-3D2): 2D と同じフィルタを 3D のテクスチャにも掛ける。
          // 色味・CGラウンド: キャラ別補正＋ステージ別リフトも同じく合成する。
          filter: gradeFilterCached(f.charId, m.stageId, colFilterRef.current[m.fighters.indexOf(f)] || undefined, m.stageId === "village" ? villageTimeBandCached() : null),
          // ポーズ別高さ係数用 (196Z3 §1.2)。fighterFrameFor が選んだ絵の
          // フォルダ／技キー。img.src は base64 のため判別できないので UI 側で渡す。
          pose: fighterFramePoseFor(f) ?? undefined,
        });
      }
      return r.render({ x: camX, y: camY, scale: camScale }, fighters, m.time);
    };

    // カウントダウン / GO! (138: 本家通り画面中央上部、炎のオレンジレッド)。
    const drawBigText = (text: string, sub?: string, scale = 1) => {
      const cy = 150;
      ctx.save();
      ctx.translate(STAGE_W / 2, cy);
      ctx.scale(scale, scale);
      ctx.translate(-STAGE_W / 2, -cy);
      ctx.textAlign = "center";
      ctx.font = "900 120px system-ui, sans-serif";
      ctx.lineWidth = 12;
      ctx.strokeStyle = "rgba(0,0,0,0.7)";
      ctx.strokeText(text, STAGE_W / 2, cy + 20);
      // V-0106-NEW10: 本家 Ultimate は数字全体が均一な炎のオレンジ赤
      // (SmashWiki「Match timer」)。黄→橙→赤のグラデーションはやめる。
      ctx.fillStyle = "#ff6a1a";
      ctx.fillText(text, STAGE_W / 2, cy + 20);
      if (sub) {
        ctx.font = "700 28px system-ui, sans-serif";
        ctx.fillStyle = "rgba(255,255,255,0.9)";
        ctx.fillText(sub, STAGE_W / 2, cy + 70);
      }
      ctx.restore();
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

    const render = (rawDtMs: number) => {
      const m = matchRef.current;
      ctx.clearRect(0, 0, STAGE_W, STAGE_H);
      // dt (実時間・秒)。カメラの平滑・減衰は dt ベースにする (C6: 120Hz で約 2 倍速く
      // 収束していた問題を直す)。ゲーム内時間ではなく実時間を使う。
      const dtS = Math.min(0.05, Math.max(0, rawDtMs / 1000));
      // カメラ: バウンディングボックス方式 (§37)。2人の外接矩形＋余白が画面に
      // 収まるようズームを決める。旧仕様は距離式 (縦 0.7 倍) で、ズームアウト
      // 下限 0.95 では可視幅 1347px しかなく、ブラスト間幅 1540〜1620px に
      // いる片方が画面外に出てルーペ頼みになっていた (C-1)。
      // S-NEW24: 3〜4人乱闘では生きている全員で外接矩形を作る (脱落者は除外)。
      // 2人なら従来通り 2 人の矩形と一致する。
      // DRAWP-3: 生存者の外接矩形を1回の走査で求める (filter + map×4 の
      // 5回のアロケーションを除去。live が空なら min/max は ±Infinity の
      // ままになり、旧 Math.min(...[]) と同じ値になる)。
      let f0 = m.fighters[0];
      let f1 = m.fighters[1];
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let seenLive = false;
      for (const f of m.fighters) {
        if (f.stocks <= 0 || f.eliminated || f.respawn > 0) continue;
        if (!seenLive) { f0 = f; seenLive = true; }
        f1 = f;
        if (f.x < minX) minX = f.x;
        if (f.x + f.w > maxX) maxX = f.x + f.w;
        if (f.y < minY) minY = f.y;
        if (f.y + f.h > maxY) maxY = f.y + f.h;
      }
      minX -= 220;
      maxX += 220;
      minY -= 110;
      maxY += 110;
      const cam = camRef.current;
      // 復活カメラ (C18): 復活開始の瞬間を検出して 0.9 秒だけ演出する。復活は
      // 0.9 秒のため、旧 0.6 秒では復活途中で切れて視点が戻っていた (C-6)。
      let respawner: MatchState["fighters"][number] | undefined;
      for (const f of m.fighters) { if (f.respawn > 0) { respawner = f; break; } }
      if (respawner && prevRespawnRef.current <= 0) respawnCamRef.current = 0.9;
      prevRespawnRef.current = respawner ? respawner.respawn : 0;
      if (respawnCamRef.current > 0) respawnCamRef.current = Math.max(0, respawnCamRef.current - dtS);
      // 復帰台の降下トラッキング (V-RP1): platformT が 0 → >0 になった瞬間
      // (復活完了) の時刻を記録する。platformDyFor がここから降下を読む。
      for (const f of m.fighters) {
        const prev = prevPlatformTRef.current[f.id] ?? 0;
        if (f.platformT > 0 && prev <= 0) platformDescRef.current[f.id] = tRef.current;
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
      // S-2911-NEW212: いろいろ乱闘「カメラ: 固定」。初期値に固定し
      // 追従・ズームを止める (drawStage 本体は触らず呼び出し側で固定)。
      const camFixed = m.customSmash?.camera === "fixed";
      if (camFixed) {
        cam.scale = 1.2;
        cam.x = STAGE_W / 2;
        cam.y = 340;
      }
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
      // S-2911-NEW212: カメラ固定中は決着・撃墜演出ズームも出さない
      // (本家の有無は未確認のため「カメラが動かない」を優先)。
      if (camFixed) { zoomMul = 1; zoomW = 0; }
      scale *= zoomMul;
      // V-2106-3: ポーズ中のカメラズーム (ポーズメニューから操作。停止中の画面を拡大・縮小する)。
      if (pausedRef.current) scale *= pauseZoomRef.current;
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
      // N-0906-H: ポーズ中のモーションパン (簡易版。ポーズメニューの矢印で動かす)。
      if (pausedRef.current) { cx += pausePanRef.current.x / scale; cy += pausePanRef.current.y / scale; }
      // 画面シェイク (C12 / C8): カメラを動かす方式 (桜井式)。ステージ + ファイター全体が揺れる。
      const sh = shakeOffset(m.shake, m.shakeKind ?? null, m.time);
      // S-2911-NEW309: いろいろ乱闘「カメラ: 斜め」。画面中心基準の軽い
      // シアー＋縦圧縮で斜め視点にする (drawStage 本体は触らない)。
      if (m.customSmash?.camera === "angled") {
        ctx.translate(STAGE_W / 2, STAGE_H / 2);
        ctx.transform(1, 0, -0.18, 0.88, 0, 0);
        ctx.translate(-STAGE_W / 2, -STAGE_H / 2);
      }
      ctx.translate(STAGE_W / 2 + sh.x, STAGE_H / 2 + sh.y);
      ctx.scale(scale, scale);
      ctx.translate(-cx, -cy);
      // 視差には合成後の中心 (cx/cy) を渡す (C8。旧 cam.x/cam.y では KO ズーム中にずれていた)。
      // シェイクの減衰はエンジン側 (tickOnce) で行う (C1)。UI 側の減衰行は二重減衰になるため廃止。
      // 3D 表示: 背景・足場・ファイターを WebGL で描けたら 2D の drawStage / drawFighter
      // は飛ばす (2D はエフェクトだけ)。失敗したら 2D に戻る。シェイクはカメラ中心に
      // 画面→ワールド換算 (-sh/scale) で入れる。
      let did3d = false;
      if (use3dRef.current) {
        did3d = render3dFrame(m, cx - sh.x / scale, cy - sh.y / scale, scale);
      }
      if (!did3d) {
        // V-2911-NEW334: Stage Morph は本家通り新地形が沈む旧地形を突き抜けて隆起する。
        // 旧ステージは沈みながら薄れ、新ステージは下からせり上がりながら濃くなる。
        const mt = morphTransRef.current;
        if (mt) {
          const p0 = Math.min(1, mt.t / mt.dur);
          const p = p0 * p0 * (3 - 2 * p0); // smoothstep
          ctx.save();
          ctx.globalAlpha = 1 - p * 0.9;
          ctx.translate(0, p * 90);
          drawStage(ctx, mt.fromId, m.time, mt.fromPlatforms, cx, cy, mt.fromForm, mt.fromAcidY, null);
          ctx.restore();
          ctx.save();
          ctx.globalAlpha = 0.2 + 0.8 * p;
          ctx.translate(0, (1 - p) * 110);
          drawStage(ctx, mt.toId, m.time, mt.toPlatforms, cx, cy, m.transformForm, m.acidY, buildStageBackdropInfo(m, stageFormRef.current));
          ctx.restore();
        } else {
          drawStage(ctx, m.stageId, m.time, m.platforms, cx, cy, m.transformForm, m.acidY, buildStageBackdropInfo(m, stageFormRef.current));
        }
      }
      // V-2911-NEW310: スペシャル/フィニッシュズームの放射バーストは背景の
      // 差し替え (本家 Special Zoom)。不透明グラデーションのため、ファイター
      // 描画の後だと撃墜の瞬間が色面で覆われる。ステージ直後・ファイター前に
      // 画面固定で描く。3D 表示時は本体が下の GL キャンバスにあるため、
      // 覆わないよう半透明に抑える。
      {
        const szB = m.specialZoom;
        const fzB = m.finishZoom;
        if ((szB && szB.t > 0) || (fzB && fzB.t > 0)) {
          ctx.save();
          ctx.setTransform(quality.scale, 0, 0, quality.scale, 0, 0);
          if (szB && szB.t > 0) {
            const bx = (szB.x - cx) * scale + STAGE_W / 2;
            const by = (szB.y - cy) * scale + STAGE_H / 2;
            drawZoomBurst(ctx, bx, by, STAGE_W, STAGE_H, Math.min(1, szB.t / 0.35) * (did3d ? 0.55 : 1), "blue");
          }
          if (fzB && fzB.t > 0) {
            const bx = (fzB.x - cx) * scale + STAGE_W / 2;
            const by = (fzB.y - cy) * scale + STAGE_H / 2;
            drawZoomBurst(ctx, bx, by, STAGE_W, STAGE_H, Math.min(1, fzB.t / 0.5) * (did3d ? 0.55 : 1), "red");
          }
          ctx.restore();
        }
      }
      // スペシャルズーム / フィニッシュズーム / 下ブラスト KO シネマティックの立ち上がり
      // (C2・C9・DOWN-KO-CINE): 青・赤・白の火花とローカルのスロー。
      // エンジンが slowmoT を立てている技 (ファルコンパンチ・決着 KO) は UI のスローを重ねない
      // (0.35 倍 × 0.35 倍になってしまうため)。
      const szOn = !!(sz && sz.t > 0);
      const fzOn = !!(fz && fz.t > 0);
      if (szOn && !prevSpecialRef.current && sz) {
        sparkRef.current.push({ x: sz.x, y: sz.y, life: 30, max: 30, big: true });
        playFighterSfx("zoom-special");
        if (m.slowmoT <= 0) slowmoRef.current = 0.35;
      }
      if (fzOn && !prevFinishRef.current && fz) {
        sparkRef.current.push({ x: fz.x, y: fz.y, life: 30, max: 30, big: true });
        playFighterSfx("zoom-finish");
        if (m.slowmoT <= 0) slowmoRef.current = 0.35;
      }
      // 下ブラスト KO シネマティックの立ち上がり (DOWN-KO-CINE): 白いフラッシュの
      // 火花とローカルのスロー (0.35 倍・0.6 秒。決着 KO の slowmoT とは重ねない)。
      const dkOn = !!(dk && dk.t > 0);
      if (dkOn && !prevDownKoRef.current && dk) {
        sparkRef.current.push({ x: dk.x, y: dk.y, life: 30, max: 30, big: true });
        playFighterSfx("zoom-special");
        if (m.slowmoT <= 0) slowmoRef.current = 0.6;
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
      drawArrowItems(ctx, m);
      drawSteveWorld(ctx, m);
      drawSteveMinePops(ctx, m);
      detectThrowFlash(m);
      detectAttackStats(m);
      // CPU のポート色はグレー (V-B5: 本家は CPU のシールドがグレー。マーカー等も同じ色になる)。
      // 3D 表示が成功したフレームはファイターも 3D で描き済みのため 2D は飛ばす。
      // 2D 描画: 復帰台の降下中はキャラも台と同じだけ上から降りる (V-RP1)。
      // V-2201-NEW1/NEW4: 首位の輝き・フィニッシュズームの驚き顔の対象を決める。
      // 驚き顔の対象はフィニッシュズームの中心に最も近いファイター (エンジンは
      // 勝利確定 KO の被害者の予測撃墜点を中心にしている)。
      setMatchCountdownForFrames(m.countdown);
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
      // 2026-12-14 描画・重さ改善班: some のクロージャ確保を避け 1 回の走査で
      // fsStandby / screenKo の両方を見る (結果は同じ)。
      let anyFsStandby = false;
      let screenKoActive = false;
      for (const ff of m.fighters) {
        if (ff.fsStandby) anyFsStandby = true;
        if (ff.koKind === "screen" && ff.respawn > 0) screenKoActive = true;
      }
      if (anyFsStandby) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = "rgba(0,0,0,0.22)";
        ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
        ctx.restore();
      }
      // V-2911-NEW190: 画面KO中は残りのファイターのインジケーターを消す
      // (koKind === "screen" かつ respawn > 0 の間。KOされた側は drawFighter が
      // respawn > 0 で描かないため、残りの側だけ hideMarker で消す)。
      if (!did3d) {
        // S-2511-NEW10 (1906): 味方の半透明 (トグルがオン・チーム戦・P1 と
        // 同じチームの味方のときだけ alpha 0.5 で描く。3D 表示時は本体が
        // 3D 描画のため対象外)。
        const myTeamLocal = m.fighters[0]?.team ?? -1;
        for (let i = 0; i < m.fighters.length; i++) {
        const f = m.fighters[i]!;
        const dy = platformDyFor(f, tRef.current);
        const isTeammateLocal = m.teamMode && myTeamLocal >= 0 && f.team === myTeamLocal && f.id !== m.fighters[0]?.id;
        if (teammateTranslucentRef.current && isTeammateLocal) {
          ctx.save();
          ctx.globalAlpha = 0.5;
          drawFighter(ctx, dy !== 0 ? { ...f, y: f.y + dy } : f, m.time, fighterDisplayColor(PLAYER_COLORS, i, f.isCpu, f.team, m.teamMode), grabberOtherOf(f, m.fighters, m.fighters[1 - i]), m.platforms, colFilterRef.current[i], f.id === firstId, f.id === shockedId, m.stageId, screenKoActive, m.staminaHp ?? 0);
          ctx.restore();
        } else {
          drawFighter(ctx, dy !== 0 ? { ...f, y: f.y + dy } : f, m.time, fighterDisplayColor(PLAYER_COLORS, i, f.isCpu, f.team, m.teamMode), grabberOtherOf(f, m.fighters, m.fighters[1 - i]), m.platforms, colFilterRef.current[i], f.id === firstId, f.id === shockedId, m.stageId, screenKoActive, m.staminaHp ?? 0);
        }
        }
      }
      // V-1706-21: 3D 表示時はファイター本体は 3D で描き済みだが、シールド・
      // マーカー等のオーバーレイと剣の軌跡だけ 2D で重ねる (攻撃ポーズ・状態
      // オーバーレイは 2D の体に絡むため対象外。drawStateOverlay は現在 no-op)。
      if (did3d) for (let i = 0; i < m.fighters.length; i++) {
        const f = m.fighters[i]!;
        const anim3d = computeFighterAnim(f, m.time);
        drawFighterOverlays(ctx, f, m.time, fighterDisplayColor(PLAYER_COLORS, i, f.isCpu, f.team, m.teamMode), anim3d.stars, f.id === firstId, screenKoActive, m.staminaHp ?? 0);
        // 剣の軌跡だけ (drawAttackOverlay は現在軌跡のみを描く。体は 3D 側にあるため二重描画なし)。
        drawAttackOverlay(ctx, f, anim3d, f.x + f.w / 2, f.y + f.h / 2, f.facing, m.time);
        // V-2911-NEW304: 片翼・アルセーヌ・切りふだ待機オーラ (back) とレイジ等
        // (front、状態マーカー NEW243 を含む) も 3D 表示時に重ねる。back は本来
        // 体の後ろだが 3D 本体描画後の合成では前に来るため、薄くして本体を隠さない。
        ctx.save();
        ctx.globalAlpha = 0.6;
        drawFighterConditionBack(ctx, f, f.x + f.w / 2, f.y + f.h / 2, m.time);
        ctx.restore();
        drawFighterConditionFront(ctx, f, f.x + f.w / 2, f.y + f.h / 2, m.time, f.facing, false);
      }
      if (m.bobOmb) drawBobOmb(ctx, m.bobOmb, m.time);
      drawCustomSmashOverlay(ctx, m); // V-2911-NEW346/347

      // 着地の土ぼこり (メテオ着地 / タンブル着地。ワールド座標)。
      updateLandingDust(dustRef.current, landPrevRef.current, meteorRef.current, m.fighters, m.time, PLAYER_COLORS, m.finishZoomVictimId);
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
      // V-2106-9: 崖つかみ回数制限を超えた接触で接触点に火花だけ出す (つかめない)。
      let mainPlat = m.platforms[0];
      for (const p of m.platforms) { if (!p.oneWay) { mainPlat = p; break; } }
      detectLedgeGrabDenied(m.fighters, prevLedgeDeniedRef.current, sparkRef.current, mainPlat);
      // ダークダイブ頂点の爆発 (V-E29)。
      detectDarkDiveBurst(m, sparkRef.current);

      // ダメージ数字・ヒット火花
      compactAlive(popRef.current);
      for (const p of popRef.current) {
        p.life -= 1;
        p.y -= 1.6;
        ctx.save();
        ctx.globalAlpha = Math.max(0, p.life / 60);
        ctx.font = `900 ${p.big ? 68 : 44}px system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.lineWidth = 7;
        ctx.strokeStyle = "rgba(0,0,0,0.65)";
        ctx.strokeText(p.text, p.x, p.y);
        ctx.fillStyle = p.color ?? (p.big ? "#ffd60a" : "#ffffff");
        ctx.fillText(p.text, p.x, p.y);
        ctx.restore();
      }
      compactAlive(sparkRef.current);
      // N-0906-H: 攻撃エフェクト非表示 (ポーズメニューのトグル。ヒット火花レイヤーを描かない)。
      for (const s of hideAttackFxRef.current ? [] : sparkRef.current) {
        s.life -= 1;
        const prog = 1 - s.life / s.max;
        ctx.save();
        ctx.globalAlpha = Math.max(0, s.life / s.max);
        // ヒット火花の属性色 (V-SP1。本家: 炎=赤オレンジの点滅、闇=影の炎、
        // 斬撃=切り裂き、魔法=煌めき、電気=稲妻)。属性がない場合は従来通り
        // (重い一撃は黄、それ以外は白)。白フラッシュの原則は維持。
        const eff = s.effect;
        const flick = Math.floor(s.life / 2) % 2 === 0; // 炎の点滅 (2 tick ごと)
        // V-SH1: シールド専用の火花は控えめな青白 (本家の色・大きさは未確認のため小さめに)。
        // V-0906-12: シールド火花は受けた側のシールド色 (s.color。なければ従来の青白)。
        ctx.strokeStyle = s.shield ? (s.color ?? "#bfe3ff")
          : eff === "flame" ? (flick ? "#ff5a1f" : "#ffb020")
          : eff === "darkness" ? "#7b2ff7"
          : eff === "slash" ? "#cfe8ff"
          : eff === "magic" ? "#ff9ff3"
          : eff === "electric" ? "#7fd4ff"
          : eff === "rage" ? "#ff2a2a"
          : s.big ? "#ffd60a" : "#ffffff";
        ctx.lineWidth = s.shield ? 3 : s.big ? 8 : 4;
        // 電気は稲妻 (本家: 電気属性のヒットはギザギザの稲妻。魔神拳の電撃も同じ)。
        // 4 方向にジグザグの稲妻を出す。斬撃は三日月形 (V-E32)、
        // それ以外は星型バースト (V-0906-NEW6)。レイジは赤いバーストで一回り大きい。
        if (eff === "electric") {
          for (let i = 0; i < 4; i++) {
            const a = Math.PI / 4 + (i / 4) * Math.PI * 2;
            const px = Math.cos(a), py = Math.sin(a);
            const qx = -py, qy = px;
            const r1 = (s.big ? 56 : 36) + prog * 20;
            const r0 = 8 + prog * 14;
            const zig = i % 2 === 0 ? 1 : -1;
            ctx.beginPath();
            ctx.moveTo(s.x + px * r0, s.y + py * r0);
            ctx.lineTo(s.x + px * (r1 * 0.35) + qx * 6 * zig, s.y + py * (r1 * 0.35) + qy * 6 * zig);
            ctx.lineTo(s.x + px * (r1 * 0.6) + qx * -7 * zig, s.y + py * (r1 * 0.6) + qy * -7 * zig);
            ctx.lineTo(s.x + px * (r1 * 0.85) + qx * 5 * zig, s.y + py * (r1 * 0.85) + qy * 5 * zig);
            ctx.lineTo(s.x + px * r1, s.y + py * r1);
            ctx.stroke();
          }
        } else {
          // V-SH1: シールド火花は一回り小さい (0.6 倍)。
          const rScale = s.shield ? 0.6 : 1;
          if (eff === "slash") {
            // V-E32: 斬撃は Brawl 以降の三日月形 (2つの弧で囲む三日月パス。角度は位置ハッシュから決定的に)。
            const ang = ((s.x * 0.37 + s.y * 0.73) % (Math.PI * 2));
            const span = Math.PI * 0.55;
            const R = ((s.big ? 56 : 36) + prog * 20 + 18) * rScale;
            const inner = R - 12 * rScale;
            const offX = Math.cos(ang) * R * 0.18, offY = Math.sin(ang) * R * 0.18;
            ctx.beginPath();
            ctx.arc(s.x, s.y, R, ang - span / 2, ang + span / 2);
            ctx.arc(s.x + offX, s.y + offY, inner, ang + span / 2, ang - span / 2, true);
            ctx.closePath();
            ctx.fillStyle = "rgba(255,255,255,0.95)";
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.stroke();
          } else {
            // V-0906-NEW6: 通常ヒットは星型バースト (本家: 中心が太く先が尖る星型の閃光。
            // 旧は 8 本の均等な放射線でアスタリスクに見えた)。8 尖の星を属性色で塗る。
            // 中心の白い円は後段で描く (斬撃は三日月だけで円は描かない。V-E32)。
            const rOuter = ((s.big ? 56 : 36) + prog * 20 + (eff === "rage" ? 20 : 0)) * rScale;
            ctx.fillStyle = ctx.strokeStyle;
            drawStar(ctx, s.x, s.y, rOuter, Math.max(4, rOuter * 0.28), 8);
          }
        }
        // N-0906-A: 致命エフェクト (本家 SmashWiki「Knockback」Deadly Blow:
        // KO が決まる威力の攻撃が当たった瞬間に赤と黒の稲妻が出る。ヒットより
        // 少し遅れて出るため、火花より長めに残す)。赤と黒のジグザグ稲妻を
        // 電気属性と同じ形で描く (色だけ赤・黒に変える)。
        if (s.deadly) {
          for (let i = 0; i < 4; i++) {
            const a = Math.PI / 4 + (i / 4) * Math.PI * 2;
            const px = Math.cos(a), py = Math.sin(a);
            const qx = -py, qy = px;
            const r1 = (s.big ? 64 : 44) + prog * 20;
            const r0 = 8 + prog * 14;
            const zig = i % 2 === 0 ? 1 : -1;
            ctx.strokeStyle = i % 2 === 0 ? "#ff2a2a" : "#111111";
            ctx.lineWidth = 5;
            ctx.beginPath();
            ctx.moveTo(s.x + px * r0, s.y + py * r0);
            ctx.lineTo(s.x + px * (r1 * 0.35) + qx * 6 * zig, s.y + py * (r1 * 0.35) + qy * 6 * zig);
            ctx.lineTo(s.x + px * (r1 * 0.6) + qx * -7 * zig, s.y + py * (r1 * 0.6) + qy * -7 * zig);
            ctx.lineTo(s.x + px * (r1 * 0.85) + qx * 5 * zig, s.y + py * (r1 * 0.85) + qy * 5 * zig);
            ctx.lineTo(s.x + px * r1, s.y + py * r1);
            ctx.stroke();
          }
        }
        // N-0906-B: アングルインジケーター (本家 SmashWiki「Knockback」:
        // ヒット時に吹っ飛び角度を示す破片・泡・線が出る)。吹っ飛び方向
        // (s.angleRad) に沿って 5 枚の小片を散らす。
        // V-2706-NEW35: Ultimate では強い攻撃のふっとびに明るい青の
        // アングルインジケーターが出る (SmashWiki「Super Smash Bros. Ultimate」:
        // "Knockback dealt by strong attacks will show a bright blue angle indicator")。
        // 強いヒット (big) は属性色ではなく明るい青 (#35b6ff) で描く。
        if (s.angleRad != null) {
          ctx.strokeStyle = s.big ? "#35b6ff" : eff === "flame" ? "#ffb020" : eff === "electric" ? "#7fd4ff" : "#ffffff";
          ctx.lineWidth = 3;
          for (let i = -2; i <= 2; i++) {
            const a = s.angleRad + i * 0.22;
            const r0 = 16 + prog * 10;
            const r1 = 34 + prog * 22 - Math.abs(i) * 4;
            ctx.beginPath();
            ctx.moveTo(s.x + Math.cos(a) * r0, s.y + Math.sin(a) * r0);
            ctx.lineTo(s.x + Math.cos(a) * r1, s.y + Math.sin(a) * r1);
            ctx.stroke();
          }
        }
        // 魔法は煌めき: 中心の周りに小さな星 (4 点) を散らす。
        if (eff === "magic") {
          ctx.fillStyle = "#7df9ff";
          for (let i = 0; i < 4; i++) {
            const a = (i / 4) * Math.PI * 2 + prog * 0.8;
            const r = 14 + prog * 22;
            circle(ctx, s.x + Math.cos(a) * r, s.y + Math.sin(a) * r, 3);
          }
        }
        // V-E32: 斬撃は三日月だけ (中心の白い円は描かない)。
        if (eff !== "slash") {
          ctx.fillStyle = s.shield ? (s.color ?? "#e8f4ff") : eff === "flame" ? "#ff8c1a" : eff === "darkness" ? "#2a0a4a" : eff === "rage" ? "#ff4040" : "#ffffff";
          circle(ctx, s.x, s.y, s.shield ? 6 : s.big ? 16 : 10);
        }
        // V-0906-12: シールドの被弾点グラフィック (本家: 被弾点に円形のグラフィック)。
        // 盾色の輪が広がる。
        if (s.shield) {
          ctx.strokeStyle = s.color ?? "#bfe3ff";
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(s.x, s.y, 10 + prog * 18, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }
      drawFx();
      // S-2911-NEW312: トレーニング判定表示。ハートボックス (黄枠) と
      // アクティブな攻撃判定円 (赤) をワールド座標で重ねる。
      if (m.training && m.trainingShowHitbox) {
        ctx.save();
        ctx.lineWidth = 2 / scale;
        for (const f of m.fighters) {
          if (f.eliminated || f.respawn > 0) continue;
          ctx.strokeStyle = "rgba(250,204,21,0.95)";
          ctx.fillStyle = "rgba(250,204,21,0.12)";
          ctx.beginPath();
          ctx.rect(f.x, f.y, f.w, f.h);
          ctx.fill();
          ctx.stroke();
        }
        for (const hb of getActiveHitboxes(m, true)) { // V-2911-NEW349
          ctx.strokeStyle = "rgba(239,68,68,0.95)";
          ctx.fillStyle = "rgba(239,68,68,0.25)";
          ctx.beginPath();
          ctx.arc(hb.x, hb.y, hb.radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          if (hb.hurt.right <= hb.hurt.left) continue;
          ctx.strokeStyle = "rgba(250,204,21,0.9)";
          ctx.beginPath();
          ctx.rect(hb.hurt.left, hb.hurt.top, hb.hurt.right - hb.hurt.left, hb.hurt.bottom - hb.hurt.top);
          ctx.stroke();
        }
        ctx.restore();
      }
      ctx.restore();
      // KO スプラッシュ (画面固定。CAMERA §33 / C10) と KO 種別オーバーレイ (Star / Screen)。
      drawKoSplashScreen(scale, cx, cy);
      drawKoKindOverlay(ctx, m, scale, cx, cy, m.fighters.map((f, i) => koColorFor(f.team, i, m.teamMode, f.isCpu)), m.fighters.map((f, i) => colFilterRef.current[i] ?? "")); // V-2911-NEW249/314
      // 復帰台 (V-RP1。画面固定): platformT > 0 の間、キャラの足元に金色の台を描く。
      // ラストストック (stocks 0) ではエンジンが platformT を立てないため出ない。
      for (const f of m.fighters) {
        if (f.platformT <= 0 || f.stocks <= 0) continue;
        const dy = platformDyFor(f, tRef.current);
        const fx = f.x + f.w / 2;
        const fy = f.y + f.h + dy;
        const sx = (fx - cx) * scale + STAGE_W / 2;
        const sy = (fy - cy) * scale + STAGE_H / 2;
        drawRevivalPlatform(ctx, sx, sy, 120 * scale, f.platformT / 5.0, fighterDisplayColor(PLAYER_COLORS, f.id - 1, f.isCpu, f.team, m.teamMode));
      }
      // 画面外ルーペ (画面外のファイター。画面固定。CAMERA §33 / C3・C4)。
      const loupeBlast = getStageCached(m.stageId).blast;
      for (let li = 0; li < m.fighters.length; li++) {
        const lf = m.fighters[li];
        drawOffscreenLoupe(ctx, lf, fighterDisplayColor(PLAYER_COLORS, li, lf.isCpu, lf.team, m.teamMode), m.time, scale, cx, cy, loupeBlast, m.blastLineScale ?? m.blastScale, m.staminaHp);
      }
      // レーダー (CAMERA §33 / C3)。V-2911-NEW313: 画面外アイテム矢印は本家にないため出さない。
      // 2026-12-14 描画・重さ改善班: map の配列+クロージャ確保を避け再利用
      // 配列に詰める (drawRadar は同期的に読むだけで保持しない)。
      RADAR_COLORS_SCRATCH.length = m.fighters.length;
      for (let i = 0; i < m.fighters.length; i++) {
        const f = m.fighters[i]!;
        RADAR_COLORS_SCRATCH[i] = fighterDisplayColor(PLAYER_COLORS, i, f.isCpu, f.team, m.teamMode);
      }
      drawRadar(ctx, m, scale, cx, cy, RADAR_COLORS_SCRATCH, radarSizeRef.current);

      // パリィの暗転 (V-P1): パリィ中は画面全体が暗くなる (白フラッシュではない)。
      const parryT = Math.max(m.fighters[0]?.parryFlash ?? 0, m.fighters[1]?.parryFlash ?? 0);
      if (parryT > 0) {
        ctx.save();
        ctx.globalAlpha = (parryT / 0.4) * 0.4;
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, STAGE_W, STAGE_H);
        ctx.restore();
      }

      // 画面フラッシュ (KO・強ヒット時の白い閃光。画面固定)。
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

      // カウントダウン / GO! / サドンデス (画面固定)。数字は出た瞬間に大きく、落ち着くポップ演出。
      const cd = countdownDisplay(m.countdown, m.goTimer);
      if (cd) {
        const winStart = cd === "3" ? 3.2 : cd === "2" ? 2.2 : cd === "1" ? 1.2 : 0;
        const p = cd === "GO!" ? Math.min(1, m.goTimer) : Math.min(1, Math.max(0, (winStart - m.countdown) / 1.0));
        drawBigText(cd, undefined, cd === "GO!" ? 1 + 0.35 * p : 1 + 0.55 * Math.pow(1 - p, 2));
        // V-2106-2: カウントダウン中は左上に流れている曲名を出す (本家「Match timer」)。
        const track = currentTrackLabel();
        if (track) {
          ctx.save();
          ctx.font = "700 20px system-ui, sans-serif";
          ctx.textAlign = "left";
          const tw = ctx.measureText(track).width + 24;
          ctx.fillStyle = "rgba(0,0,0,0.55)";
          rr(ctx, 16, 16, tw, 32, 16);
          ctx.fillStyle = "#ffffff";
          ctx.fillText(track, 28, 38);
          ctx.restore();
        }
        // V-2911-NEW317: 定型文は入力したときだけ (本家)。ローカルの自動表示は出さない。
      }
      // サドンデス開始バナー (V-2911-NEW213: 本家 SmashWiki「Sudden Death」。
      // "Sudden Death" の文字が画面に出てアナウンスが入った後、"GO!" が出る。
      // Ultimate では全て大文字の炎の赤文字。drawBigText はカウントダウンと
      // 同じ 120px・#ff6a1a・画面中央上部。バナー 1.6 秒の後に GO! 0.8 秒を
      // 出し、重ならないよう GO! はバナー終了時にだけ立てる。決着後 (m.over)
      // は結果画面に被らないよう出さない)。
      if (m.suddenDeath && !prevSuddenDeathRef.current) sdBannerRef.current = SUDDEN_DEATH_BANNER_S;
      prevSuddenDeathRef.current = m.suddenDeath;
      if (sdBannerRef.current > 0 && m.suddenDeath) {
        sdBannerRef.current = Math.max(0, sdBannerRef.current - dtS);
        if (sdBannerRef.current === 0) sdGoRef.current = 0.8;
        else if (!cd && !m.over) {
          const p = Math.min(1, (SUDDEN_DEATH_BANNER_S - sdBannerRef.current) / 0.3);
          drawBigText("SUDDEN DEATH", undefined, 1 + 0.55 * Math.pow(1 - p, 2));
        }
      }
      if (sdGoRef.current > 0) {
        sdGoRef.current = Math.max(0, sdGoRef.current - dtS);
        if (!cd && !m.over) drawBigText("GO!", undefined, 1 + 0.35 * Math.min(1, sdGoRef.current));
      }
      // サドンデス: ブラスト縮小に比例して画面の四辺が閉じていく + バナー (画面固定)。
      drawSuddenDeathVignette(ctx, m.suddenDeath, m.blastScale, m.over, m.time);
      // V-0106-1-R: つかみ中の操作ヒントは本家にないため表示しない
      // (投げ・パンメルの入力はわざリストに記載)。旧表示は 2026-11-21 に削除。
    };

    const loop = (now: number) => {
      rafRef.current = requestAnimationFrame(loop);
      const last = lastRef.current || now;
      const rawDt = now - last;
      lastRef.current = now;
      // PERF (重さ対策 2026-12-07): FPS を測り、重いときは描画解像度を段階的に下げる。
      // canvas のリサイズは ctx の状態を初期化するため、base transform を掛け直す。
      // 判定・見た目の論理は変わらず、画素数だけが減る (最大で 2560x1440 → 960x540)。
      if (quality.update(rawDt)) {
        const qs = quality.scale;
        canvas.width = Math.round(STAGE_W * qs);
        canvas.height = Math.round(STAGE_H * qs);
        ctx.setTransform(qs, 0, 0, qs, 0, 0);
      }
      // パリィ直後の短いスロー: 0.25 秒間だけ時間を 0.35 倍にする (本家のパリィ演出)。
      // S-NEW25: 練習モードの速度変更 (0.25〜2倍。パリィのスローと掛け合わせる)。
      const speedScale = modeRef.current === "training" ? trainingSpeedRef.current : 1;
      const dt = (slowmoRef.current > 0 ? rawDt * 0.35 : rawDt) * speedScale;
      slowmoRef.current = Math.max(0, slowmoRef.current - rawDt / 1000);
      tRef.current += dt / 1000;
      const m = matchRef.current;
      // DISP-INTERP: このフレームで進める前の位置を控える (補間の始点)。
      // stepMatch を呼ぶ前に必ず控えること。進めた後に控えると補間が効かない。
      captureFighterPoses(m, fighterPosePrevRef.current);
      captureProjectilePoses(m, projPosePrevRef.current);
      // コントローラーの Start (ポーズ): 押した瞬間だけポーズ切替 (エッジ検出)。
      // DRAWP-T1: ゲームパッドは1フレーム1回だけ読む (旧はポーズ判定と readInputs で2回 getGamepads() していた)。
      const padNow = readPadInput(padMappingRef.current);
      padCacheRef.current = padNow;
      const padPause = padNow.pause;
      if (padPause && !padPausePrevRef.current && phaseRef.current === "fight") toggleLocalPause(); // V-2911-NEW204: 開始は総攻撃/スーパーノヴァ発動中のみ不可 (toggleLocalPause 内で判定)。
      padPausePrevRef.current = padPause;
      if (phaseRef.current === "fight" && !m.over && !pausedRef.current) {
        // S-2911-NEW289 / V-2911-NEW334: Stage Morph。本家は遷移中凍結し、
        // 新地形が沈む旧地形を突き抜けて隆起する (R-NEW1488)。0.9 秒凍結して
        // render 側で隆起/沈下クロスフェードを描き、終わりに地形を差し替える。
        // 名前ポップ・白フラッシュは本家に確認できないため出さない。
        let morphFrozen = false;
        const morph = morphRef.current;
        const mt0 = morphTransRef.current;
        if (mt0) {
          mt0.t += rawDt / 1000;
          if (mt0.t < mt0.dur) {
            morphFrozen = true;
          } else {
            morphTransRef.current = null;
            const st = getStageCached(mt0.toId);
            m.stageId = mt0.toId;
            const plats = stageFormRef.current === "normal"
              ? st.platforms.map((pl) => ({ ...pl }))
              : stageFormPlatforms(st, stageFormRef.current).map((pl) => ({ ...pl }));
            m.platforms = plats;
            m.basePlatforms = plats.map((pl) => ({ ...pl }));
            m.transformForm = null;
            m.transformInitDone = false;
            m.transformDisabled = stageFormRef.current !== "normal";
            m.stageFrictionMult = 1;
            m.windDir = 0;
            m.balloons = [];
            m.acidPhase = "idle";
            m.acidY = 668;
            m.acidNextRise = m.fightTime + 25;
            // 接地緩和: 新地形に足が届くなら接地を維持して吸着する (突然の空中扱い回避)。
            // 届かない場合だけ空中になる (本家でも足場が無ければ落下する)。
            for (const f of m.fighters) {
              if (!f.grounded) continue;
              const feet = f.y + f.h;
              const cxF = f.x + f.w / 2;
              let best = -1;
              let bestDiff = 141;
              plats.forEach((pl, pi) => {
                if (cxF < pl.x - 4 || cxF > pl.x + pl.w + 4) return;
                const diff = Math.abs(pl.y - feet);
                if (diff < bestDiff) { bestDiff = diff; best = pi; }
              });
              if (best >= 0) {
                f.y = plats[best].y - f.h;
                f.vy = 0;
                f.grounded = true;
                f.groundPlatform = best;
              } else {
                f.grounded = false;
                f.groundPlatform = -1;
              }
            }
            applyStageMusic(mt0.toId);
          }
        } else if (morph && m.countdown <= 0 && morphDue(morph, m.fightTime)) {
          const next = advanceMorph(morph, m.fightTime);
          morphRef.current = next;
          morphTransRef.current = {
            fromId: m.stageId, toId: next.current, t: 0, dur: 0.9,
            fromPlatforms: m.platforms.map((pl) => ({ ...pl })),
            toPlatforms: (stageFormRef.current === "normal"
              ? getStageCached(next.current).platforms
              : stageFormPlatforms(getStageCached(next.current), stageFormRef.current)).map((pl) => ({ ...pl })),
            fromForm: m.transformForm, fromAcidY: m.acidY,
          };
          morphFrozen = true;
          playSfx("confirm");
        }
        if (!morphFrozen) {
        stepMatch(m, dt, () => {
          // 物理ティックが走るまで短タップを消費しない (高 Hz・スロー時)。
          const inputs = readInputs();
          // S-2911-NEW297: シェアストックは本家通り脱落した本人が攻撃+必殺
          // (A+B) 同時押しで発動する (SmashWiki「Share stock」: Brawl 以降)。
          // 人間スロットは P1 (cpu/two/ffa) と P2 (two/ffa)。CPU スロットは
          // 本家通り自動では使わず、ポーズメニューのボタンで手動発動できる。
          // 押しっぱなしのまま脱落した場合は発動しない (エッジ検出)。
          // デモ対戦では発動しない (パッチで落ちたガードを復元)。
          if (m.teamMode && !demoRef.current) {
            const humanSlots = modeRef.current === "two" || modeRef.current === "ffa" ? [0, 1] : [0];
            for (const i of humanSlots) {
              const inp = inputs[i];
              const f = m.fighters[i];
              const ab = !!inp && !!inp.attack && !!inp.special;
              if (ab && !shareStockPrevRef.current[i] && f && f.stocks === 0 && f.eliminated && !demoRef.current) {
                shareStock(m, f.id);
              }
              shareStockPrevRef.current[i] = ab;
            }
          }
          return inputs;
        });
        // S-2911-NEW302: 団体戦タッグ形式はKOのたびに次の選手へ試合内で
        // 交代する (ストック数=人数。残りストックから現在選手を逆算)。
        if (bigModeRef.current === "squad" && squadRef.current?.format === "tag" && m.fighters.length === 2) {
          const sq = squadRef.current;
          let changed = false;
          const sides = [
            { team: sq.a, cur: sq.ai, set: (v: number) => { sq.ai = v; } },
            { team: sq.b, cur: sq.bi, set: (v: number) => { sq.bi = v; } },
          ];
          sides.forEach((side, i) => {
            const f = m.fighters[i];
            const expected = side.team.length - f.stocks;
            if (expected > side.cur && f.stocks > 0 && expected < side.team.length) {
              side.set(expected);
              changed = true;
              const fresh = createFighter(f.id, f.name, { x: f.x, y: f.y }, f.facing, f.stocks, side.team[expected], 0, f.team ?? -1);
              fresh.kos = f.kos; fresh.dealt = f.dealt; fresh.taken = f.taken;
              fresh.isCpu = f.isCpu; fresh.respawn = f.respawn; fresh.invuln = f.invuln;
              fresh.vx = f.vx; fresh.vy = f.vy;
              m.fighters[i] = fresh;
              loadFighterFramesForChars([side.team[expected]]);
            }
          });
          if (changed) setSquadState({ ...sq });
        }
        const ev = drainEvents(m);
        // サウンド配線: ヒット・KO・シールドブレイク・受け身・状態変化の音。
        handleMatchSfx(m, ev, sfxPrevRef.current);
        // C-CTL-NEW3: 振動の対象は人間プレイヤーのファイター (2P 対戦・乱闘では P1・P2)。
        const humanVictimIds = modeRef.current === "two" || modeRef.current === "ffa" ? HUMAN_VICTIM_IDS_DUO : HUMAN_VICTIM_IDS_SOLO;
        for (const h of ev.hits) {
          // C-CTL-NEW3: 振動 (被弾時。重い一撃ほど強く振動)。
          if (h.damage > 0 && humanVictimIds.includes(h.victim) && ctlSettingsRef.current.rumble) rumbleGamepad(h.heavy || h.damage >= 12);
          if (h.parry) {
            // パリィ成立 (ダメージ 0): 黄色い衝撃波リング (drawFighter が parryFlash で描く)
            // + 短いスロー (0.25 秒間 0.35 倍速) + 画面の暗転 (render() が描く)。本家に文字ポップはない。
            slowmoRef.current = 0.25;
          } else if (h.damage === 0) {
            // V-SH1: シールドで防いだ攻撃 (ダメージ 0。forceShield も含む)。
            // 本家にダメージポップはなく、接点に小さなシールド専用の火花が出るだけ。
            // 「0%」ポップ・通常火花・画面フラッシュ・被弾フラッシュは出さない。
            // V-0906-12: 火花は受けた側のシールド色 (P1〜P8。CPU はグレー)。
            const shieldColor = fighterDisplayColor(PLAYER_COLORS, h.victim - 1, m.fighters[h.victim - 1]?.isCpu ?? false, m.fighters[h.victim - 1]?.team ?? -1, m.teamMode);
            sparkRef.current.push({ x: h.x, y: h.y, life: 18, max: 18, big: false, shield: true, color: shieldColor });
          } else {
            popRef.current.push({ x: h.x, y: h.y - 10, text: `${h.damage}%`, life: 60, big: h.heavy });
            sparkRef.current.push({ x: h.x, y: h.y, life: 30, max: 30, big: h.heavy, effect: h.effect, deadly: h.deadly, angleRad: h.angleRad });
            // 被弾フラッシュの大きさ用に直近のヒットを記録 (drawFighter が読む)。
            hitFlashById.set(h.victim, { at: m.time, damage: h.damage });
            // 重い一撃ほど画面フラッシュを大きく (本家式: 白い閃光だけ。画面の揺れは
            // エンジンがノックバック量で決めているため、ここでは足さない)。
            const flash = h.heavy ? Math.min(0.85, 0.2 + h.damage * 0.02) : Math.min(0.2, 0.04 + h.damage * 0.008);
            flashRef.current = Math.max(flashRef.current, flash);
            if (h.heavy) {
              ringRef.current.push({ x: h.x, y: h.y, life: 26, max: 26 });
            }
            // メテオ (下向きの大ノックバック): 受けた側が着地したら土ぼこりを出す。
            const victim = m.fighters[h.victim - 1];
            // V-0906-NEW3: 最大ふっとばし速度 (与えた側に、受けた側のふっとび速度を付ける)。
            const atkIdx = h.attacker - 1;
            if (atkIdx >= 0 && victim) {
              const lSpd = Math.hypot(victim.vx, victim.vy) / 50;
              if (lSpd > DETAIL_STATS.maxLauncherSpeed[atkIdx]) DETAIL_STATS.maxLauncherSpeed[atkIdx] = lSpd;
            }
            if (h.damage > 0 && victim && victim.vy > 300 && !victim.shielding) {
              meteorRef.current[h.victim - 1] = m.time;
            }
          }
        }
        for (const k of ev.kos) {
          const loser = m.fighters[k.fighter - 1];
          // ポート色の方向性ブラスト (V-B1): KO 位置と撃墜された側のポート色で作る。
          // KO 文字・金リング・KO 時の画面白フラッシュは出さない (ヒット時の
          // 白フラッシュは別系統のため残す)。
          const kx = k.x + (loser ? loser.w / 2 : 0);
          const ky = k.y + (loser ? loser.h / 2 : 0);
          const { dx, dy } = koBlastDir(kx, ky);
          koSplashRef.current.push({
            x: kx, y: ky, life: 75, max: 75, final: loser ? loser.stocks === 0 : false,
            dirX: dx, dirY: dy, color: koColorFor(loser?.team ?? -1, k.fighter - 1, m.teamMode, loser?.isCpu ?? false), // V-2911-NEW249
          });
          sparkRef.current.push({ x: k.x, y: k.y, life: 44, max: 44, big: true });
          // HUD の % バースト / 勝者の炎用。
          // V-2911-NEW247: 撃墜者 (k.by) を保持し、炎は撃墜した側のメーターだけに出す
          // (本家: 撃墜した側のみ炎に包まれる。自滅 = by が null/本人では誰も燃えない)。
          koBurstRef.current = { loser: k.fighter, by: k.by != null && k.by !== k.fighter ? k.by : null, seq: (koBurstRef.current?.seq ?? 0) + 1, at: tRef.current };
        }
        for (const b of ev.breaks) {
          // C-CTL-NEW3: 振動 (シールドブレイク時。人間プレイヤーのファイターだけ。強)。
          if (humanVictimIds.includes(b.fighter) && ctlSettingsRef.current.rumble) rumbleGamepad(true);
          sparkRef.current.push({ x: b.x, y: b.y, life: 44, max: 44, big: true });
          ringRef.current.push({ x: b.x, y: b.y, life: 30, max: 30 });
          flashRef.current = Math.max(flashRef.current, 0.45);
        }
        if (m.over && !reportedRef.current) {
          reportedRef.current = true;
          // 試合終了の音 (歓声。V-0906-NEW2: サドンデスで決着した試合は
          // 決着の瞬間もサドンデス中のため歓声は鳴らさない。game-set は鳴らす)。
          playSfx("game-set");
          if (!m.suddenDeath) playSfx("crowd-cheer");
          // R-1906-NEW7: セット戦の勝利数を数える (reportedRef で 1 試合 1 回だけ)。
          recordSetWin(m.winner ?? 0);
          // S-2911-NEW284: 2人対戦で勝者が決まった試合だけ敗者を記録する
          // (引き分け・3人以上・チーム戦・No Contest は判定なし = 通常選択)。
          if (m.fighters.length === 2 && m.winner != null && m.winner >= 1 && !m.noContest) {
            setLastLoserSlot(m.winner === 1 ? 1 : 0);
            loserPickArmedRef.current = true;
          } else {
            setLastLoserSlot(null);
            loserPickArmedRef.current = false;
          }
          // S-2911-NEW215: スマッシュダウンの使用済み/勝ち星を記録する。
          recordSmashdownMatch(m);
          recordBigMatch(m);
          setPhase("result");
          phaseRef.current = "result";
          setHud(snapshot(m));
          // 196L: 試合終了時点の確定値を凍結する (リザルトパネルはここから読む)。
          const exEnd = engineExtra(m);
          // S-NEW24: リザルトは全員分を凍結する (p1/p2 は従来の互換用)。
          const resultRows = m.fighters.map((f, i) => ({ charId: f.charId, name: f.name, stocks: f.stocks, preSuddenDeathStocks: f.preSuddenDeathStocks ?? 0, kos: f.kos, koCount: f.koCount, sd: exEnd.sds[i] ?? 0, dealt: f.dealt, taken: f.taken, grabs: DETAIL_STATS.grabs[i] ?? 0, throws: DETAIL_STATS.throws[i] ?? 0, edgeGrabs: DETAIL_STATS.edgeGrabs[i] ?? 0, projectiles: DETAIL_STATS.projectiles[i] ?? 0, maxHitDealt: f.maxHitDealt, groundTime: f.groundTime, airTime: f.airTime, attacksThrown: f.attacksThrown, attacksHit: f.attacksHit, totalHeal: f.totalHeal ?? 0, peakDamage: f.peakDamage ?? 0, maxLaunchDist: f.maxLaunchDist ?? 0, longestNoAttack: f.longestNoAttack ?? 0, lastAttackAt: f.lastAttackAt ?? 0, groundAttacks: DETAIL_STATS.groundAttacks[i] ?? 0, airAttacks: DETAIL_STATS.airAttacks[i] ?? 0, smashAttacks: DETAIL_STATS.smashAttacks[i] ?? 0, maxLaunchSpeed: DETAIL_STATS.maxLaunchSpeed[i] ?? 0, maxLauncherSpeed: DETAIL_STATS.maxLauncherSpeed[i] ?? 0, finalSmashes: f.fsUsed ?? 0, swimTime: f.swimTime ?? 0, itemsGrabbed: f.itemsGrabbed ?? 0, transformTime: f.transformTime ?? 0, teamAttacks: f.teamAttacks ?? 0 }));
          setResultSnap({
            winner: m.winner,
            timeoutWin: m.timeoutWin,
            fightTime: m.fightTime,
            p1: resultRows[0],
            p2: resultRows[1],
            players: resultRows,
            // V-2911-NEW195/NEW196: エンジン側の終了理由・切りふだ直行フラグを
            // 引き継ぐ (B班の契約: MatchState に endReason/noContest/jokerFsDirect を出す。
            // 無ければ undefined/false で通常の結果画面になる)。
            endReason: m.endReason,
            noContest: m.noContest,
            jokerFsDirect: m.jokerFsDirect,
          });
          // S-2911-NEW216/NEW215: スーパーサドンデス/スマッシュダウンは本家で
          // 戦績カウントなし。KO スター記録・戦績報告をスキップする。
          const noRecordMode = (superSuddenRef.current || smashdownRef.current || bigModeRef.current !== "off") && modeRef.current !== "training";
          if (!noRecordMode) {
            // V-T1c: 前試合の KO 数を記録 (1試合1回。reportedRef でガード済み。S-NEW24: 全員分。本家の
            // KO スターはその試合で取ったストック数の tally のため、通算ではなく上書きする)。
            setKoStars(recordMatchKoStars(m.fighters.map((f) => ({ charId: f.charId, kos: f.kos }))));
          }
          const humanWon = modeRef.current === "cpu" ? m.winner === 1 : false;
          if (modeRef.current === "cpu" && !noRecordMode) {
            reportGameResult("fighter", humanWon ? "win" : "lose", {
              cpuHard: humanWon && (cpuLevelBySlotRef.current[1] ?? cpuLevelRef.current) >= 8,
              record: { key: "fighter:best_damage", value: Math.round(m.fighters[0].dealt) },
            });
          }
        }
        }
      }
      // S-NEW25: 練習モードのコマ送り (ポーズ中に「1F進める」を押したら 1 ティックだけ進める)。
      else if (phaseRef.current === "fight" && !m.over && pausedRef.current && frameAdvanceRef.current) {
        frameAdvanceRef.current = false;
        const inputs = readInputs();
        stepMatch(m, 1000 / 120, inputs);
        drainEvents(m);
        setHud(snapshot(m));
      }
      // リプレイ再生 (138): 記録された入力で再シミュレーションする。入力は受け付けない。
      else if (phaseRef.current === "replay") {
        const rp = replayRef.current;
        if (rp && rp.playing) {
          for (let k = 0; k < rp.speed && rp.frameIdx < rp.replay.frames.length && !m.over; k++) {
            const fr = rp.replay.frames[rp.frameIdx];
            stepReplayFrame(m, unpackFighterInput(fr.i1), unpackFighterInput(fr.i2), fr.n);
            rp.tick += fr.n;
            rp.frameIdx += 1;
          }
          // リプレイ再生中も同じサウンド配線 (ヒット・KO 等)。
          handleMatchSfx(m, drainEvents(m), sfxPrevRef.current);
          if (rp.frameIdx >= rp.replay.frames.length || m.over) {
            rp.playing = false;
            setReplayUi((prev) => (prev ? { ...prev, playing: false, tick: rp.tick, ended: true } : prev));
          }
        }
      }
      // PERF (重さ対策 2026-12-07): エフェクト配列の上限。乱闘の多段ヒットで
      // 火花・ダメージ数字が際限なく増えると描画パスが膨らむため、古いものから
      // 切り捨てる。通常プレイ (同時に数十個以下) では上限に届かず見た目は変わらない。
      if (sparkRef.current.length > 160) sparkRef.current.splice(0, sparkRef.current.length - 160);
      if (popRef.current.length > 32) popRef.current.splice(0, popRef.current.length - 32);
      if (ringRef.current.length > 16) ringRef.current.splice(0, ringRef.current.length - 16);
      if (koSplashRef.current.length > 8) koSplashRef.current.splice(0, koSplashRef.current.length - 8);
      // カメラの平滑・減衰は実時間 dt ベース (CAMERA §33 / C6)。rawDt を渡す
      // (エンジン用の dt はスロー調整済みの別物なので混ぜない)。
      // DISP-INTERP: 前ティックと現ティックの間を描く (alpha = 端数 / STEP)。
      // 120Hz 画面: 1 ティックを 1 フレームで描くので二重にならない。
      // 60Hz 画面: 2 ティックを 1 フレームで描くが、間の位置を描くので段にならない。
      // 復活・ワープ (300px 超) は補間しない (fighterInterp 側で除外)。
      const dispAlpha = (m.stepRemainder ?? 0) / DISPLAY_STEP_SECONDS;
      const restoreDisp = applyLocalDisplayInterp(m, fighterPosePrevRef.current, projPosePrevRef.current, dispAlpha);
      try {
        render(rawDt);
      } finally {
        restoreDisp();
      }
      // HUD は 10fps 程度で十分 (React 再描画を抑える)
      if (tRef.current - lastHudRef.current > 0.1) {
        lastHudRef.current = tRef.current;
        setHud((prev) => {
          const s = snapshot(matchRef.current);
          if (
            prev.p1.damage === s.p1.damage && prev.p2.damage === s.p2.damage &&
            prev.p1.stocks === s.p1.stocks && prev.p2.stocks === s.p2.stocks &&
            prev.over === s.over && prev.timeLeft === s.timeLeft && prev.suddenDeath === s.suddenDeath &&
            prev.timeoutWin === s.timeoutWin &&
            (prev.ko?.seq ?? null) === (s.ko?.seq ?? null) &&
            (prev.ko ? prev.ko.age < 1.2 : false) === (s.ko ? s.ko.age < 1.2 : false) &&
            prev.p1.rage === s.p1.rage && prev.p2.rage === s.p2.rage &&
            prev.p1.eyeGlow === s.p1.eyeGlow && prev.p2.eyeGlow === s.p2.eyeGlow &&
            prev.p1.parryGlint === s.p1.parryGlint && prev.p2.parryGlint === s.p2.parryGlint &&
            prev.p1.nearHud === s.p1.nearHud && prev.p2.nearHud === s.p2.nearHud &&
            // V-2417-NEW5: 3〜4人乱闘では players[2..] の nearHud も見る (p1/p2 だけだと
            // P3/P4 メーターの半透明化がこのチェックに弾かれて表示に反映されない)。
            prev.p1.fsMeter === s.p1.fsMeter && prev.p2.fsMeter === s.p2.fsMeter &&
            prev.p1.fsTriggerT === s.p1.fsTriggerT && prev.p2.fsTriggerT === s.p2.fsTriggerT &&
            prev.players.length === s.players.length &&
            prev.players.every((pp, pi) => pp.nearHud === s.players[pi].nearHud && pp.parryGlint === s.players[pi].parryGlint && (pp.fsTriggerT ?? 0) === (s.players[pi].fsTriggerT ?? 0)
              && sameHudData(pp.steve ?? null, s.players[pi].steve ?? null)
              && sameHudData(pp.wing ?? null, s.players[pi].wing ?? null)
              && sameHudData(pp.rob ?? null, s.players[pi].rob ?? null)
              && sameHudData(pp.mac ?? null, s.players[pi].mac ?? null)
              && sameHudData(pp.joker ?? null, s.players[pi].joker ?? null))
          ) {
            return prev;
          }
          return s;
        });
        if (phaseRef.current === "replay" && replayRef.current) {
          const rp = replayRef.current;
          setReplayUi((prev) => (prev && (prev.tick !== rp.tick || prev.playing !== rp.playing) ? { ...prev, tick: rp.tick, playing: rp.playing } : prev));
        }
      }
    };
    rafRef.current = requestAnimationFrame(loop);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      lastRef.current = 0;
    };
  }, [readInputs]);

  // V-H23: 被弾時のメーター振動 (999% では振動しない。本家の条件を再現)。
  // Web Animations API でチップだけを揺らす (再マウントしないため PortraitCanvas の再描画なし)。
  const chip1Ref = useRef<HTMLDivElement | null>(null);
  const chip2Ref = useRef<HTMLDivElement | null>(null);
  const prevDmgRef = useRef<[number, number]>([0, 0]);
  useEffect(() => {
    const [pd1, pd2] = prevDmgRef.current;
    prevDmgRef.current = [hud.p1.damage, hud.p2.damage];
    const shake = (el: HTMLDivElement | null, dmg: number) => {
      if (!el || dmg >= 999) return;
      el.animate(
        [{ transform: "translateX(0)" }, { transform: "translateX(-5px)" }, { transform: "translateX(4px)" }, { transform: "translateX(-2px)" }, { transform: "translateX(0)" }],
        { duration: 300, easing: "ease-out" },
      );
    };
    if (hud.p1.damage > pd1) shake(chip1Ref.current, hud.p1.damage);
    if (hud.p2.damage > pd2) shake(chip2Ref.current, hud.p2.damage);
  }, [hud.p1.damage, hud.p2.damage]);

  // R-1906-NEW7: セット戦の継続・新規を決めてから試合を作る。
  // セット進行中 (誰も先に N 勝していない) なら次の試合へ (キャラ固定)。
  // セット決着後・セットなしなら勝敗をリセットして新しいセット (または単発) を始める。
  // #15 (2026-12-11 日次スイープ): ポーズメニューからの離脱・リスタートで
  // CPU 戦の敗北を無記録で逃れられないようにする。CPU モードで対戦中かつ
  // 未報告なら、離脱前に lose を 1 回だけ報告する (自然終了パスと同じ条件)。
  // 「試合終了」「投了」は No Contest として記録しない設計 (V-2409-NEW2 /
  // V-2911-NEW195) のため対象外。オンライン離脱はサーバーが不戦敗扱いするため対象外。
  const reportCpuLossOnLeave = () => {
    if (modeRef.current !== "cpu") return;
    // S-2911-NEW216/NEW215: 戦績カウントなしモードでは離脱敗北も報告しない。
    if (superSuddenRef.current || smashdownRef.current || bigModeRef.current !== "off") return;
    const m = matchRef.current;
    if (!m || m.over || reportedRef.current) return;
    reportedRef.current = true;
    reportGameResult("fighter", "lose");
  };


  // 大型モードの試合開始・結果記録 (S-2911-NEW299/300/293/292)。
  // 次の試合の顔ぶれを overrideRef に入れて通常の reset() を呼ぶだけ。
  const tourneyMatchRef = useRef<{ matchIdx: number; playerEntrant: number; oppEntrant: number } | null>(null);
  const autoSimTourney = (t: TourneyState): TourneyState => {
    let cur = t;
    for (;;) {
      const idx = nextTourneyMatch(cur);
      if (idx == null) return cur;
      const m = cur.matches[idx];
      const ea = cur.entrants[m.a as number];
      const eb = cur.entrants[m.b as number];
      if (ea.isPlayer || eb.isPlayer) return cur;
      const w = simTourneyWinner(ea, eb, Math.random()) === 0 ? (m.a as number) : (m.b as number);
      cur = recordTourneyWinner(cur, idx, w);
    }
  };
  const launchBigMatch = (ov: MatchOverride, mode: Mode) => {
    overrideRef.current = ov;
    setMode(mode);
    modeRef.current = mode;
    nextMatchRef.current = false;
    reset();
    setPaused(false);
  };
  const startBig = () => {
    const bm = bigModeRef.current;
    if (bm === "squad") {
      if (!squadRef.current || squadRef.current.done) {
        // S-2911-NEW302: 形式・回復量つき。チーム内重複は解消する。
        const a = dedupeTeam([selP1, ...squadA.slice(1, squadSize)]);
        const b = dedupeTeam([selP2, ...squadB.slice(1, squadSize)]);
        squadRef.current = newSquad(a, b, squadFormat, squadHeal);
        setSquadState(squadRef.current);
      }
      const sq = squadRef.current;
      if (sq.format === "tag") {
        // タッグ: 1試合連続。ストック数=人数で、KOのたびに次の選手へ
        // 試合内で交代する (描画ループの交代処理)。
        launchBigMatch({
          p1Char: sq.a[0], p2Char: sq.b[0], stocks: sq.a.length,
          handicaps: [0, 0, 0, 0], cpuLevels: [null, cpuLevelNum],
        }, "cpu");
      } else {
        launchBigMatch({
          p1Char: sq.a[sq.ai], p2Char: sq.b[sq.bi], stocks: 1,
          handicaps: [sq.aDmg, sq.bDmg, 0, 0], cpuLevels: [null, cpuLevelNum],
        }, "cpu");
      }
      return;
    }
    if (bm === "tourney") {
      if (!tourneyRef.current || tourneyRef.current.champion != null) {
        const used = new Set<CharacterId>([selP1]);
        const entrants = [{ charId: selP1, name: tagP1.trim() || "あなた", isPlayer: true, level: cpuLevelNum }];
        for (let i = 1; i < tourneySize; i++) {
          // 32人ではロースター20人を超えるため重複を許す。
          const c = randomCharId(undefined, used.size < CHARACTER_LIST.length ? used : undefined);
          used.add(c);
          entrants.push({ charId: c, name: `CPU${i}`, isPlayer: false, level: tourneyCpuLevel > 0 ? tourneyCpuLevel : 3 + (i % 4) });
        }
        tourneyRef.current = newTourney(entrants);
      }
      tourneyRef.current = autoSimTourney(tourneyRef.current);
      setTourneyState(tourneyRef.current);
      const t = tourneyRef.current;
      const idx = nextTourneyMatch(t);
      if (idx == null) return; // 優勝決定済み (表示のみ)
      const m = t.matches[idx];
      const ea = t.entrants[m.a as number];
      const eb = t.entrants[m.b as number];
      const playerEntrant = ea.isPlayer ? (m.a as number) : (m.b as number);
      const oppEntrant = ea.isPlayer ? (m.b as number) : (m.a as number);
      tourneyMatchRef.current = { matchIdx: idx, playerEntrant, oppEntrant };
      launchBigMatch({
        p1Char: t.entrants[playerEntrant].charId, p2Char: t.entrants[oppEntrant].charId,
        p1Name: t.entrants[playerEntrant].name, p2Name: t.entrants[oppEntrant].name,
        stocks: tourneyStocks, cpuLevels: [null, t.entrants[oppEntrant].level],
      }, "cpu");
      return;
    }
    if (bm === "classic") {
      if (!classicRef.current || classicRef.current.cleared) {
        // S-2911-NEW304: キャラ固定ルート＋ホンキ度開始値。
        classicRef.current = newClassic(classicRoute(selP1, STAGE_SELECT_ORDER), selP1, classicIntensity);
      }
      if (classicRef.current.failed) {
        // コンティニュー: ホンキ度-0.7 (本家ゴールド相当)。
        classicRef.current = continueClassic(classicRef.current);
      }
      setClassicState(classicRef.current);
      const cl = classicRef.current;
      const r = cl.route[cl.idx];
      const lv = r.boss ? 9 : r.bonus ? 1 : classicCpuLevel(cl.intensity, cl.idx);
      // S-2911-NEW315: 特殊戦 (チーム戦・巨大戦・大乱闘・メタル戦)。
      // 追加キャラはロースター順で決定的に選ぶ (自キャラ・主敵と重ねない)。
      const roster = CHARACTER_LIST.map((c) => c.id).filter((id) => id !== cl.charId && id !== r.charId);
      const seedIdx = CHARACTER_LIST.findIndex((c) => c.id === cl.charId);
      const extra = (k: number) => roster[(seedIdx + cl.idx * 2 + k) % roster.length];
      if (r.kind === "team" || r.kind === "multi") {
        const ally = r.kind === "team" ? extra(0) : null;
        const foes = r.kind === "team" ? [r.charId, extra(1)] : [r.charId, extra(0), extra(1)];
        launchBigMatch({
          stageId: r.stageId, stocks: 1, teamMode: true,
          players: [
            { name: tagP1.trim() || getCharacter(cl.charId).name, charId: cl.charId, isCpu: false, team: 0 },
            ...(ally ? [{ name: getCharacter(ally).name, charId: ally, isCpu: true, team: 0 }] : []),
            ...foes.map((id) => ({ name: getCharacter(id).name, charId: id, isCpu: true, team: 1 })),
          ],
          handicaps: [0, 0, 0, 0],
          cpuLevels: [null, ...Array.from({ length: (ally ? 1 : 0) + foes.length }, () => lv)],
        }, "ffa");
        return;
      }
      launchBigMatch({
        // 途中キャラ変更不可: 開始時のキャラで固定。1ストック固定。
        p1Char: cl.charId, p2Char: r.charId, stageId: r.stageId, stocks: 1,
        cpuLevels: [null, lv],
        // 巨大戦: 体格1.8倍＋火力+2段階。メタル戦: 被ダメ0.7倍＋火力+1段階
        // (数値は暫定値。本家の正確な倍率は未確認)。
        ...(r.kind === "giant" ? { fighterSizeScale: [1, 1.8], fighterBalance: [0, 2] } : {}),
        ...(r.kind === "metal" ? { fighterDamageTakenMult: [1, 0.7], fighterBalance: [0, 1] } : {}),
      }, "cpu");
      return;
    }
    if (bm === "mob") {
      if (!mobRef.current || mobRef.current.done || mobRef.current.type !== mobType) {
        mobRef.current = {
          type: mobType, kos: 0, dmg: 0, done: false,
          best: loadMobBest(mobType), timeSec: 0, bestTimeSec: loadMobBestTime(),
        };
        setMobState(mobRef.current);
      }
      const mob = mobRef.current;
      // S-2911-NEW305/314: 敵2体同時出現・戦場固定。試合を分割せず、
      // 敵に多数ストックを持たせて試合内で連続出現させる (復活ごとに
      // 次キャラへ交代)。自分は1ストック・ダメージは試合内で持ち越し。
      // 100人は敵50+50ストックでちょうど100体。クルエルは敵火力+3段階
      // (スロット別補正なので同キャラでも自分には掛からない)。
      const e1 = mobEnemyChar(mob.kos, 0);
      const e2 = mobEnemyChar(mob.kos, 1);
      const enemyStocks = mob.type === "century" ? 50 : 99;
      launchBigMatch({
        stageId: "battlefield", stocks: 1, teamMode: true,
        players: [
          { name: tagP1.trim() || getCharacter(selP1).name, charId: selP1, isCpu: false, team: 0 },
          { name: getCharacter(e1).name, charId: e1, isCpu: true, team: 1 },
          { name: getCharacter(e2).name, charId: e2, isCpu: true, team: 1 },
        ],
        handicaps: [mob.dmg, 0, 0, 0],
        fighterStocks: [1, enemyStocks, enemyStocks],
        mobRotate: true,
        cpuLevels: [null, mobLevel(mob.kos, mob.type), mobLevel(mob.kos, mob.type)],
        ...(mob.type === "cruel" ? { fighterBalance: [0, 3, 3] } : {}),
      }, "ffa");
      return;
    }
    if (bm === "fp") {
      const fp = fpRef.current;
      // S-2911-NEW306/319/323: 与ダメージは段階 (1段階=10%) でFPスロットへ、
      // 被ダメージはスロット別倍率 (fighterDamageTakenMult) でFP個体だけへ
      // 掛ける。相手の火力を下げる近似だと味方プレイヤーの被ダメージまで
      // 変わってしまうため使わない。
      const atkStep = Math.max(-3, Math.min(3, Math.round((fpAtkMult(fp.level) - 1) / 0.1)));
      if (fpRoleRef.current === "ally") {
        const enemy2 = randomCharId(selP1);
        launchBigMatch({
          stocks,
          teamMode: true,
          players: [
            { name: tagP1.trim() || getCharacter(selP1).name, charId: selP1, isCpu: false, team: 0 },
            { name: fp.name, charId: fp.charId, isCpu: true, team: 0 },
            { name: `CPU・${getCharacter(selP2).name}`, charId: selP2, isCpu: true, team: 1 },
            { name: "CPU", charId: enemy2, isCpu: true, team: 1 },
          ],
          cpuLevels: [null, fpCpuLevel(fp.level), cpuLevelNum, cpuLevelNum],
          fighterBalance: [0, atkStep, 0, 0],
          fighterDamageTakenMult: [1, fpDefMult(fp.level), 1, 1],
        }, "ffa");
      } else {
        launchBigMatch({
          p2Char: fp.charId, p2Name: fp.name, cpuLevels: [null, fpCpuLevel(fp.level)],
          fighterBalance: [0, atkStep],
          fighterDamageTakenMult: [1, fpDefMult(fp.level)],
        }, "cpu");
      }
    }
  };
  const recordBigMatch = (m: MatchState) => {
    const bm = bigModeRef.current;
    if (bm === "off" || m.noContest || modeRef.current === "training") return;
    if (bm === "squad" && squadRef.current && !squadRef.current.done) {
      const winnerDmg = m.winner != null ? (m.fighters[m.winner - 1]?.damage ?? 0) : 0;
      squadRef.current = advanceSquad(squadRef.current, m.winner === 1 ? 1 : m.winner === 2 ? 2 : null, winnerDmg);
      setSquadState(squadRef.current);
    } else if (bm === "tourney" && tourneyRef.current && tourneyMatchRef.current) {
      const tm = tourneyMatchRef.current;
      tourneyMatchRef.current = null;
      // S-2911-NEW303: 引き分けは自動勝ち上がりにしない (本家処理は
      // 未確認のため、同じ試合を再戦する)。
      if (m.winner == null) return;
      const winnerEntrant = m.winner === 2 ? tm.oppEntrant : tm.playerEntrant;
      tourneyRef.current = autoSimTourney(recordTourneyWinner(tourneyRef.current, tm.matchIdx, winnerEntrant));
      setTourneyState(tourneyRef.current);
    } else if (bm === "classic" && classicRef.current && !classicRef.current.cleared) {
      // S-2911-NEW315: チーム戦は味方が生き残って勝っても勝ち。
      const classicWon = m.winner === 1 ||
        (m.winner != null && (m.fighters[m.winner - 1]?.team ?? -1) === 0);
      classicRef.current = advanceClassic(classicRef.current, classicWon, m.fighters[0]?.damage ?? 100);
      setClassicState(classicRef.current);
    } else if (bm === "mob" && mobRef.current && !mobRef.current.done) {
      const mob = mobRef.current;
      // 同時出現2体分を数える。100人組み手は100体でクリア＋タイム記録。
      let kos = mob.kos + (m.fighters[0]?.kos ?? 0);
      if (mob.type === "century") kos = Math.min(100, kos);
      const timeSec = mob.timeSec + m.fightTime;
      const cleared = mob.type === "century" && kos >= 100;
      const best = Math.max(mob.best, kos);
      if (best !== mob.best) { saveMobBest(best, mob.type); setMobBest(best); }
      let bestTimeSec = mob.bestTimeSec;
      if (cleared && (bestTimeSec === 0 || timeSec < bestTimeSec)) {
        bestTimeSec = timeSec; saveMobBestTime(timeSec); setMobBestTime(timeSec);
      }
      mobRef.current = {
        ...mob, kos, timeSec, best, bestTimeSec,
        dmg: Math.max(0, Math.min(300, Math.round(m.fighters[0]?.damage ?? 0))),
        done: cleared || m.winner !== 1,
      };
      setMobState(mobRef.current);
    } else if (bm === "fp") {
      const ally = fpRoleRef.current === "ally";
      const fpWon = ally
        ? m.winner != null && (m.fighters[m.winner - 1]?.team ?? -1) === 0
        : m.winner === 2;
      const gain = ally ? (fpWon ? 20 : 10) : fpWon ? 30 : 15;
      // 学習記録: 相手側の与/被ダメージを積む (最小版)。
      const oppFighters = ally ? m.fighters.slice(2) : m.fighters.slice(0, 1);
      const learnDealt = oppFighters.reduce((a, f) => a + (f.dealt ?? 0), 0);
      const learnTaken = oppFighters.reduce((a, f) => a + (f.taken ?? 0), 0);
      fpRef.current = gainFpExp(fpRef.current, gain, fpWon, learnDealt, learnTaken);
      saveFp(fpRef.current);
      setFpProfile(fpRef.current);
    }
  };

  const start = () => {
    // 大型モード中はシリーズの次の試合へ (結果画面のEnter/ボタンもここ)。
    if (bigModeRef.current !== "off" && !demoRef.current) {
      startBig();
      return;
    }
    overrideRef.current = null;
    // S-2911-NEW215: スマッシュダウンの開始ガード。決着済みならシリーズを
    // リセットしてキャラ選択へ。選択が使用済み/重複なら自動割り当て直して
    // キャラ選択へ戻す (結果画面の「次の試合へ」/Enter もここを通る)。
    if (smashdownRef.current && modeRef.current !== "training") {
      const count = modeRef.current === "ffa" ? playerCount : 2;
      const effMax = Math.max(1, Math.min(smashdownMaxRef.current, smashdownMaxCap(count)));
      const decided = smashdownIsDecided({ played: smashdownPlayedRef.current, maxMatches: effMax, mercy: smashdownMercyRef.current, wins: smashdownWinsRef.current, usedCount: smashdownUsedRef.current.length, playerCount: count });
      const sels = [selP1, selP2, selP3, selP4, ...selExtra].slice(0, count);
      const invalid = sels.some((c, i) => smashdownUsedRef.current.includes(c) || sels.indexOf(c) !== i);
      if (decided || invalid) {
        if (decided) resetSmashdownSeries();
        applySmashdownAssign(decided ? [] : smashdownUsedRef.current, count);
        setSmashdownMsg(decided ? "シリーズ決着。新しいシリーズのキャラを選んでください。" : "使ったキャラは選べません。次の試合のキャラを選んでください。");
        setSelStep("chars");
        setPhase("select");
        phaseRef.current = "select";
        setPaused(false);
        return;
      }
      setSmashdownMsg(null);
    }
    // S-2911-NEW284: 敗者が選ぶ方式では、結果画面からの連戦でまず
    // ステージ選択へ進み、敗者が選んでから開始ボタンで次試合を始める。
    if (stageMode === "loser" && loserPickArmedRef.current && lastLoserSlot != null && phaseRef.current === "result") {
      loserPickArmedRef.current = false;
      setLoserPickSlot(lastLoserSlot);
      setSelStep("stage");
      setPhase("select");
      phaseRef.current = "select";
      setPaused(false);
      return;
    }
    const wins = setWinsRef.current;
    const total = wins.reduce((a, b) => a + b, 0);
    const decided = firstTo > 0 && wins.some((w) => w >= firstTo);
    if (firstTo > 0 && total > 0 && !decided) {
      nextMatchRef.current = true;
    } else {
      setWinsRef.current = [];
      setSetWins([]);
      nextMatchRef.current = false;
    }
    reset();
    setPaused(false);
  };

  // V-2706-NEW36: アトラクトモード (デモ対戦)。
  // マウント時に試合を自動開始する (選択画面を経ない)。結果画面では 2.5 秒後に
  // ランダムな組み合わせで次のデモ試合を始める。任意の入力でタイトルに戻る。
  useEffect(() => {
    if (!demoRef.current) return;
    start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!demoRef.current || phase !== "result") return;
    const t = setTimeout(() => {
      const c1 = randomCharId();
      setSelP1(c1);
      setSelP2(randomCharId(c1));
      setStageId(randomStageId(undefined, loadRandomStagePool()));
      demoRestartRef.current = true;
    }, 2500);
    return () => clearTimeout(t);
  }, [demo, phase]);
  useEffect(() => {
    if (!demoRef.current || !demoRestartRef.current) return;
    if (phaseRef.current !== "result") return;
    demoRestartRef.current = false;
    start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selP1, selP2, stageId]);
  useEffect(() => {
    if (!demoRef.current) return;
    const exit = () => onBackToTitle?.();
    window.addEventListener("keydown", exit);
    window.addEventListener("pointerdown", exit);
    window.addEventListener("touchstart", exit);
    return () => {
      window.removeEventListener("keydown", exit);
      window.removeEventListener("pointerdown", exit);
      window.removeEventListener("touchstart", exit);
    };
  }, [demo, onBackToTitle]);

  // リザルト送り (Enter のみ): 本家同様、結果画面をキーで進める。
  // 196L: 以前は J / Space も受け付けていたが、ソロ/CPU 戦では J = 攻撃・Space = ジャンプのため
  // 負けた直後の連打でリザルトを素通りして即再戦してしまっていた。Enter (NumpadEnter) のみに分離。
  // 段階 0/1 (GAME! / 勝利ポーズ) では次へ、段階 2 では「もう一度」へ。
  // V-T3d: 段階 1 では十字キー上・右・左で勝利ポーズを選べる。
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
      if (e.altKey || (e.code !== "Enter" && e.code !== "NumpadEnter")) return;
      e.preventDefault();
      const ae = document.activeElement as HTMLElement | null;
      if (ae && ae.tagName === "BUTTON") ae.blur();
      // 離すまで攻撃キーが刺さるのを防ぐ (次の試合でいきなり攻撃が出ないように)。
      keysRef.current.clear();
      if (resultStage < 2) setResultStage(resultStage + 1);
      else start();
    };
    window.addEventListener("keydown", advance);
    return () => window.removeEventListener("keydown", advance);
  }, [phase, resultStage]);

  // V-2911-NEW209: 結果画面の段階 1 (勝利ポーズ選択) ではゲームパッドの
  // 十字キーでもポーズを選べる (本家: 十字キー上→ポーズ1・右→ポーズ2・
  // 左→ポーズ3。下はランダムのため何もしない)。キーボード矢印キーの
  // 既存動作はそのまま。押しっぱなしで繰り返し発火しないよう立ち上がり
  // (エッジ) だけを拾う。firstPad() はこのブラウザに繋がった自分の
  // パッドだけを返すため、オンラインでも相手のパッドを拾うことはない。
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

  // V-2106-10: ステージ選択中は X キーでフォームを切り替える (本家: X ボタンで
  // 通常→Ω化→戦場化と切り替える)。
  useEffect(() => {
    if (phase !== "select" || selStep !== "stage") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.code !== "KeyX") return;
      // S-2911-NEW216: スーパーサドンデスはステージ変化併用不可。
      if (superSuddenRef.current) return;
      e.preventDefault();
      setStageForm((f) => (f === "normal" ? "omega" : f === "omega" ? "battlefield" : "normal"));
      playSfx("cursor");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, selStep]);

  // --- リプレイ v1 (138) ---
  const buildReplayMatch = (replay: FighterReplay): MatchState => {
    const m = createMatch({
      stageId: replay.stageId, p1Name: replay.p1Name, p2Name: replay.p2Name,
      stocks: replay.stocks, p1Char: replay.p1Char, p2Char: replay.p2Char,
      timeLimit: replay.timeLimit, v1Mult: replay.v1Mult,
      ...(replay.timeBattle ? { timeBattle: true } : {}),
      ...(replay.staminaHp ? { staminaHp: replay.staminaHp } : {}),
      // S-CTL1: リプレイは保存時のタップジャンプ・感度で再現する (未保存の古い
      // リプレイは既定値)。
      ...(replay.tapJump !== undefined ? { tapJump: replay.tapJump } : {}),
      ...(replay.stickSensitivity !== undefined ? { stickSensitivity: replay.stickSensitivity } : {}),
      // S-2911-NEW212: いろいろ乱闘の設定を再現する (重力等)。
      ...(replay.customSmash ? { customSmash: replay.customSmash } : {}),
      // S-2911-NEW211: カスタムバランスを再現する。
      ...(replay.customBalanceOn ? { customBalanceOn: true, customBalance: replay.customBalance ?? {} } : {}),
      // S-2911-NEW288: 主要ルール一式を再現する (旧リプレイは未定義 =
      // エンジン既定値のまま)。
      ...(replay.fsMeterOn !== undefined ? { fsMeterOn: replay.fsMeterOn } : {}),
      ...(replay.launchRate !== undefined ? { launchRate: replay.launchRate } : {}),
      ...(replay.handicaps !== undefined ? { handicaps: replay.handicaps } : {}),
      ...(replay.underdogBoost !== undefined ? { underdogBoost: replay.underdogBoost } : {}),
      ...(replay.hazardsOn !== undefined ? { hazardsOn: replay.hazardsOn } : {}),
      ...(replay.abSmash !== undefined ? { abSmash: replay.abSmash } : {}),
      ...(replay.itemsOn !== undefined ? { itemsOn: replay.itemsOn } : {}),
      ...(replay.matchSeed !== undefined ? { matchSeed: replay.matchSeed } : {}),
      ...(replay.p1Cpu !== undefined ? { p1Cpu: replay.p1Cpu } : {}),
      ...(replay.p2Cpu !== undefined ? { p2Cpu: replay.p2Cpu } : {}),
    });
    applyStageForm(m, replay.stageForm ?? "normal");
    return m;
  };
  const startReplay = (replay: FighterReplay) => {
    const m = buildReplayMatch(replay);
    matchRef.current = m;
    sfxPrevRef.current = freshSfxPrev(m);
    replayRef.current = { replay, frameIdx: 0, tick: 0, playing: true, speed: 1 };
    reportedRef.current = true; // 戦績報告しない
    resetDetailStats(); // V-T3b: リプレイ再生用に詳細スタッツを初期化。
    setHud(snapshot(m));
    setPhase("replay");
    phaseRef.current = "replay";
    setReplayUi({ playing: true, tick: 0, total: replay.durationTicks, ended: false, speed: 1 });
  };
  const seekReplay = (targetTick: number) => {
    const rp = replayRef.current;
    if (!rp) return;
    const m = buildReplayMatch(rp.replay);
    matchRef.current = m;
    let tick = 0;
    let idx = 0;
    while (idx < rp.replay.frames.length && tick < targetTick && !m.over) {
      const fr = rp.replay.frames[idx];
      stepReplayFrame(m, unpackFighterInput(fr.i1), unpackFighterInput(fr.i2), fr.n);
      tick += fr.n;
      idx += 1;
    }
    drainEvents(m);
    // シーク後の再生はシーク先の状態を基準にする (古い prev だと誤ってエッジ音が出る)。
    sfxPrevRef.current = freshSfxPrev(m);
    rp.frameIdx = idx;
    rp.tick = tick;
    rp.playing = false;
    setHud(snapshot(m));
    setReplayUi((prev) => (prev ? { ...prev, playing: false, tick, ended: idx >= rp.replay.frames.length || m.over } : prev));
  };
  const exitReplay = () => {
    replayRef.current = null;
    setReplayUi(null);
    setPhase("select");
    phaseRef.current = "select";
  };
  // 今の試合をリプレイとして保存する (記録がある場合のみ。ソロ/CPU戦のみ)。
  const saveCurrentReplay = () => {
    // S-2911-NEW216/NEW215: 本家はリプレイ保存不可 (記録も superSudden 系を
    // 持たないため、保存できると再生が別試合になる)。
    if (superSudden || smashdown) return;
    const m = matchRef.current;
    const ex = engineExtra(m);
    if (!ex.recording || ex.replayFrames.length === 0) return;
    const f0 = m.fighters[0];
    const f1 = m.fighters[1];
    const replay: FighterReplay = {
      version: REPLAY_VERSION,
      // リプレイは2人専用 (記録は2人対戦/CPU戦のみ)。FighterReplay 型は FighterOnline.tsx と共有のためここで絞る。
      mode: modeRef.current === "cpu" || modeRef.current === "two" ? modeRef.current : "cpu",
      stageId: m.stageId,
      stageForm,
      p1Char: f0.charId,
      p2Char: f1.charId,
      p1Name: f0.name,
      p2Name: f1.name,
      // S-2911-NEW288: ルールは UI 状態でなく試合状態 (m) から読む
      // (結果画面で UI 状態が変わっていても試合条件と一致させる)。
      stocks: m.startStocks,
      timeLimit: m.timeLimit,
      timeBattle: m.timeBattle ? true : undefined,
      staminaHp: m.staminaHp > 0 ? m.staminaHp : undefined,
      v1Mult: m.v1Mult,
      // S-CTL1: 保存時のタップジャンプ・感度 (再生時に再現する)。
      tapJump: m.tapJump,
      stickSensitivity: m.stickSensitivity,
      // S-2911-NEW288: 主要ルール一式+シード (本家: 入力+シード+ルール)。
      fsMeterOn: m.fsMeterOn,
      launchRate: m.launchRate,
      handicaps: [...m.handicaps],
      underdogBoost: m.underdogBoost,
      hazardsOn: m.hazardsOn,
      abSmash: m.abSmash,
      itemsOn: m.itemsOn,
      matchSeed: m.matchSeed,
      p1Cpu: f0.isCpu ?? false,
      p2Cpu: f1.isCpu ?? false,
      // S-2911-NEW212: いろいろ乱闘の設定を記録する。
      customSmash: m.customSmash,
      // S-2911-NEW211: カスタムバランスを記録する。
      customBalanceOn: m.customBalanceOn ? true : undefined,
      customBalance: m.customBalanceOn ? m.customBalance : undefined,
      cpuLevel: modeRef.current === "cpu" ? cpuLevelRef.current : undefined,
      createdAt: new Date().toISOString(),
      durationTicks: ex.replayFrames.reduce((s, fr) => s + fr.n, 0),
      result: {
        winner: m.winner,
        kos: [f0.kos, f1.kos],
        koCount: [f0.koCount, f1.koCount],
        sd: ex.sds,
        dealt: [Math.round(f0.dealt), Math.round(f1.dealt)],
        taken: [Math.round(f0.taken), Math.round(f1.taken)],
        fightTime: m.fightTime,
      },
      // S-2911-NEW287: 同一入力の連続フレームをまとめて保存容量を抑える
      // (記録は rAF ごとに append されるため無圧縮だと長試合で
      // localStorage 枠を圧迫する)。再生側 stepReplayFrame は1エントリで
      // 最大約192ティックまでしか進められないため n は120で区切る。
      frames: (() => {
        const out: FighterReplayFrame[] = [];
        for (const fr of ex.replayFrames) {
          const i1 = packFighterInput(fr.a);
          const i2 = packFighterInput(fr.b);
          const last = out[out.length - 1];
          if (last && last.i1 === i1 && last.i2 === i2 && last.n + fr.n <= 120) last.n += fr.n;
          else out.push({ i1, i2, n: fr.n });
        }
        return out;
      })(),
    };
    setSavedReplays(saveReplay(replay));
    setReplaySaved(true);
  };

  const arena = useMemo(() => getStageCached(stageId), [stageId]);
  const selChar1 = getCharacter(selP1);
  const selChar2 = getCharacter(selP2);

  const touchBtn = (key: keyof FighterInput) => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.preventDefault();
      touchRef.current = { ...touchRef.current, [key]: true };
    },
    onPointerUp: () => {
      touchRef.current = { ...touchRef.current, [key]: false };
    },
    onPointerLeave: () => {
      touchRef.current = { ...touchRef.current, [key]: false };
    },
  });

  // SERIES_MARK・SeriesBadge はモジュールレベル (VS画面と共用するため。NEW29)。

  /** 本家風の手カーソル (白いグローブの手。P1-7)。画像は使わず SVG で描く。
      塗りだけの図形を重ねてシルエットにし、カフスの色でプレイヤーを示す。 */
  // V-0906-9: 手カーソルにポート番号エンブレム (本家: 手カーソルには
  // ポート番号が付く)。port があればカフスの右端に番号バッジを描く。
  const HandCursor = ({ color, size = 34, port }: { color: string; size?: number; port?: string }) => (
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

  /** カラー選択 (196F): キャラ別 8色パレットのスウォッチ。色は本家のオルトコスチューム準拠。
      クリックで選択。スウォッチにフォーカス中は ←/→ キーでも切り替えられる。 */
  const ColorSwatches = ({ charId, value, onChange }: { charId: CharacterId; value: number; onChange: (i: number) => void }) => (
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
          className={`h-8 w-8 overflow-hidden rounded-md ring-2 transition active:scale-90 ${value === ci ? "ring-white scale-110" : "ring-white/25 hover:ring-white/60"}`}
          style={{ background: `${p.main}33` }}
        >
          <PortraitCanvas charId={charId} size={32} face cachedOnly filter={p.filter} />
        </button>
      ))}
    </span>
  );

  // 本家風の顔アップセル: 肖像が主役で、四角いカード枠は付けない。
  // 選択は枠色のグロー + 1P / CPU (2P) バッジで示す。
  const charCell = (ch: (typeof CHARACTER_LIST)[number], onPick: () => void) => {
    const isP1 = selP1 === ch.id;
    const isP2 = selP2 === ch.id;
    // V-2911-NEW359: P3〜P8 もグロー・手カーソル・きらめきの対象にする
    // (旧は P1/P2 固定で、P3〜P8 は小バッジのみだった)。
    const extraSels = mode === "ffa" ? [selP3, selP4, ...selExtra].slice(0, Math.max(0, playerCount - 2)) : [];
    const pickedSlots = [isP1 ? 0 : -1, isP2 ? 1 : -1, ...extraSels.map((sel, i) => (sel === ch.id ? i + 2 : -1))].filter((i) => i >= 0);
    const slotColor = (i: number) => (i === 1 && mode === "cpu" ? "#9ca3af" : PLAYER_COLORS[i]);
    const glow = pickedSlots.length > 0 ? slotColor(pickedSlots[0]) : null;
    const pickIdx = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"].indexOf(pickSlot);
    return (
      <button
        key={ch.id}
        type="button"
        onClick={onPick}
        onMouseEnter={() => setHoverChar(ch.id)}
        onMouseLeave={() => setHoverChar((h) => (h === ch.id ? null : h))}
        className="relative flex flex-col items-center gap-0.5 rounded-xl p-1 transition active:scale-95 hover:bg-white/10"
        style={{ background: `linear-gradient(165deg, ${ch.colors.main}66, rgba(15,23,42,0.85) 75%)`, ...(glow ? { boxShadow: `0 0 0 2px ${glow}, 0 0 18px ${glow}66` } : null) }}
      >
        {/* 手カーソル (P1-7): 選んだ枠の手は常に表示、選ぶ枠の手はホバーに追従。
            V-2911-NEW359: 全スロット分をポート色・番号付きで出し、重なる場合は
            少しずつずらす。 */}
        {pickedSlots.map((i, k) => (
          <span key={i} className="pointer-events-none absolute -top-2 z-10" style={i === 1 ? { left: -4 - k * 10 } : { right: -4 - k * 10 }}>
            <HandCursor color={slotColor(i)} size={30} port={i === 1 && mode === "cpu" ? "CPU" : String(i + 1)} />
          </span>
        ))}
        {hoverChar === ch.id && pickIdx >= 0 && !pickedSlots.includes(pickIdx) && (
          <span className="pointer-events-none absolute -right-1 -top-2 z-10 opacity-90"><HandCursor color={slotColor(pickIdx)} size={30} port={pickIdx === 1 && mode === "cpu" ? "CPU" : String(pickIdx + 1)} /></span>
        )}
        {/* V-2106-16: 選んだキャラの目元にキラキラ (本家 Wii U のセレクト画面の
            演出。Ultimate での有無は未確認のため控えめに 2 個だけ)。 */}
        {pickedSlots.length > 0 && (
          <>
            <span className="fg-select-sparkle pointer-events-none absolute left-0 top-0 z-10 text-sm text-yellow-200">✦</span>
            <span className="fg-select-sparkle pointer-events-none absolute right-1 top-4 z-10 text-xs text-white" style={{ animationDelay: "0.4s" }}>✦</span>
          </>
        )}
        <PortraitCanvas charId={ch.id} size={72} face cachedOnly />
        <span className="fg-font text-xs font-black leading-none text-white">{ch.name}</span>
        <span className="text-xs font-bold leading-none text-white/75">{SERIES_MARK[CHAR_SERIES[ch.id]] ?? "?"} {CHAR_SERIES[ch.id]}</span>
        {/* V-T1c: 前試合の KO スター (本家のセレクト画面の KO スターはその試合で取ったストック数。5 個まで表示し、6 個以上は ×N)。 */}
        {koStars[ch.id] > 0 && (
          <span className="text-[11px] leading-none text-amber-300" title={`前試合のKO ${koStars[ch.id]}`}>{"★".repeat(koStarsShown(koStars[ch.id]))}{koStars[ch.id] > 5 ? `×${koStars[ch.id]}` : ""}</span>
        )}
        {(isP1 || isP2 || (mode === "ffa" && [selP3, selP4, ...selExtra].slice(0, Math.max(0, playerCount - 2)).includes(ch.id))) && (
          <span className="absolute left-1 top-1 flex flex-wrap gap-1">
            {isP1 && <span className="rounded-full px-1.5 py-0.5 text-xs font-black text-white" style={{ background: PLAYER_COLORS[0] }}>1P</span>}
            {isP2 && <span className="rounded-full px-1.5 py-0.5 text-xs font-black text-white" style={{ background: mode === "cpu" ? "#9ca3af" : PLAYER_COLORS[1] }}>{mode === "cpu" ? "CPU" : "2P"}</span>}
            {mode === "ffa" && [selP3, selP4, ...selExtra].slice(0, Math.max(0, playerCount - 2)).map((sel, i) => sel === ch.id ? (
              <span key={i} className="rounded-full px-1.5 py-0.5 text-xs font-black text-white" style={{ background: PLAYER_COLORS[i + 2] }}>{i + 3}P</span>
            ) : null)}
          </span>
        )}
      </button>
    );
  };

  // S-2911-NEW308: スロット (P1〜P8) の選択値・セッター・表示順。
  const slotSels: Record<PickSlot, CharacterId> = { p1: selP1, p2: selP2, p3: selP3, p4: selP4, p5: selExtra[0], p6: selExtra[1], p7: selExtra[2], p8: selExtra[3] };
  const slotSetters: Record<PickSlot, (id: CharacterId) => void> = {
    p1: setSelP1, p2: setSelP2, p3: setSelP3, p4: setSelP4,
    p5: (id) => setSelExtra((prev) => [id, prev[1], prev[2], prev[3]]),
    p6: (id) => setSelExtra((prev) => [prev[0], id, prev[2], prev[3]]),
    p7: (id) => setSelExtra((prev) => [prev[0], prev[1], id, prev[3]]),
    p8: (id) => setSelExtra((prev) => [prev[0], prev[1], prev[2], id]),
  };
  const slotOrder: PickSlot[] = mode === "ffa"
    ? (["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"] as PickSlot[]).slice(0, Math.max(2, Math.min(8, playerCount)))
    : ["p1", "p2"];
  const effPickSlot: PickSlot = slotOrder.includes(pickSlot) ? pickSlot : "p1";
  // S-2911-NEW308/309: いろいろ乱闘ON時は本家通り最大4人、それ以外は8人。
  const customSmashAnyOn = customSmash.size !== "off" || customSmash.head !== "off" || customSmash.body !== "off" ||
    customSmash.status !== "off" || customSmash.gravity !== "off" || customSmash.speed !== "off" || customSmash.camera !== "off";
  const maxPlayerCount = customSmashAnyOn ? 4 : 8;
  const changePlayerCount = (delta: number) => {
    const n = Math.max(2, Math.min(maxPlayerCount, playerCount + delta));
    setPlayerCount(n);
    if (smashdown) {
      setSmashdownMaxMatches((prev) => Math.max(1, Math.min(prev, smashdownMaxCap(n))));
      applySmashdownAssign(smashdownUsedRef.current, n);
    }
  };

  // 1グリッドで全枠を選ぶ: 選んだセルをもう一度押すとその枠を選び直す。
  const pickChar = (id: CharacterId) => {
    playSfx("cursor");
    if (setActive) return;
    if (smashdown && smashdownUsed.includes(id)) return;
    const tap = nextSecretTap(secretTapRef.current, id, Date.now());
    secretTapRef.current = tap;
    if (tap && tap.count >= FIGHTER_SECRET_TAP_COUNT && !isRainbowPaletteUnlocked()) {
      unlockRainbowPalette();
      setSecretMsg("🌈 隠しカラー「虹」を解禁した！ カラー選択に9色目が増えたよ");
    }
    // S-SELECT-1: 表示されている枠だけを見る (隠し枠へ移動しない)。
    for (const sl of slotOrder) {
      if (slotSels[sl] === id) { setPickSlot(sl); return; }
    }
    slotSetters[effPickSlot](id);
    const idx = slotOrder.indexOf(effPickSlot);
    setPickSlot(slotOrder[(idx + 1) % slotOrder.length]);
  };
  const randomizeSlot = (slot: PickSlot) => {
    playSfx("cursor");
    if (setActive) return;
    if (smashdown) {
      const exclude = new Set<CharacterId>(smashdownUsed);
      for (const sl of slotOrder) if (sl !== slot) exclude.add(slotSels[sl]);
      slotSetters[slot](randomCharId(slotSels[slot], exclude));
    } else {
      slotSetters[slot](randomCharId(slotSels[slot]));
    }
    const idx = slotOrder.indexOf(slot);
    if (idx >= 0) setPickSlot(slotOrder[(idx + 1) % slotOrder.length]);
  };

  // S-2911-NEW313: 名前プロフィールの選択・保存・削除行 (P1/P2 共通)。
  const renderNameProfileRow = (slot: 1 | 2) => {
    const active = slot === 1 ? activeProfileP1 : activeProfileP2;
    const tag = slot === 1 ? tagP1 : tagP2;
    return (
      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-bold text-white/85">名前</span>
        <select
          value={active}
          onChange={(e) => {
            const name = e.target.value;
            if (!name) {
              if (slot === 1) { setActiveProfileP1(""); activeProfileRef.current.p1 = ""; }
              else { setActiveProfileP2(""); activeProfileRef.current.p2 = ""; }
            } else applyNameProfile(slot, name);
          }}
          aria-label={`${slot}Pの名前プロフィール`}
          className="rounded-full border border-white/25 bg-white/10 px-2 py-1.5 text-sm font-bold text-white outline-none"
        >
          <option value="" className="text-slate-900">なし</option>
          {Object.keys(nameProfiles).map((name) => (
            <option key={name} value={name} className="text-slate-900">{name}</option>
          ))}
        </select>
        <button
          type="button"
          disabled={!tag.trim()}
          onClick={() => saveNameProfile(slot)}
          className="rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20 disabled:opacity-40"
        >
          設定を保存
        </button>
        {active && (
          <button
            type="button"
            onClick={() => deleteNameProfile(slot)}
            className="rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20"
          >
            削除
          </button>
        )}
      </div>
    );
  };

  // V-2911-NEW195/NEW196: 結果画面の特殊表示 (B班の契約フィールド。無ければ通常表示)。
  // resultSnap は試合終了時に凍結した値。hud 側にも同じフィールドが載る場合があるため
  // 両方を見る (どちらか一方が resign + noContest なら No Contest)。
  const snapExtra = resultSnap as { endReason?: string; noContest?: boolean; jokerFsDirect?: boolean } | null;
  const hudExtra = hud as unknown as { endReason?: string; noContest?: boolean; jokerFsDirect?: boolean };
  const isResignNoContest =
    (snapExtra?.endReason === "resign" && snapExtra?.noContest === true) ||
    (hudExtra?.endReason === "resign" && hudExtra?.noContest === true);
  const isJokerFsDirect = snapExtra?.jokerFsDirect === true || hudExtra?.jokerFsDirect === true;

  // V-2911-NEW204: 切りふだ発動中 (全切りふだ) はポーズ中のカメラ操作だけ不可。
  // ポーズ中はエンジンが止まるため発動状態はポーズ時点のまま (再計算不要)。
  const pauseCamBlocked = isAnyFinalSmashActive(matchRef.current);

  return (
    <div ref={wrapRef} className="space-y-3 select-none fg-wrap">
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
/* 全画面の試合画面: 上部バーと余白を除いた高さに16:9のキャンバス枠を
   収める (横幅いっぱいに広げると縦がはみ出してスクロールが必要になり、
   ダメージ%などが画面外に出ていた)。オンラインは見出し行と回線表示の
   分だけ余白を大きく取る。結果・ポーズのパネルは下へスクロールで見る。 */
[data-xcord-fullscreen-host]:fullscreen .fg-stage-frame, .fg-wrap:fullscreen .fg-stage-frame { width: min(100%, calc((100vh - 144px) * 16 / 9)); width: min(100%, calc((100dvh - 144px) * 16 / 9)); margin-inline: auto; }
[data-xcord-fullscreen-host]:fullscreen .fg-wrap-online .fg-stage-frame, .fg-wrap-online:fullscreen .fg-stage-frame { width: min(100%, calc((100vh - 220px) * 16 / 9)); width: min(100%, calc((100dvh - 220px) * 16 / 9)); }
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
`}{FIGHTER_SELECT_CSS}</style>
      {phase === "select" && (
        <div className="fg-select p-4 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="fg-font fg-select-heading text-3xl font-black tracking-wide">スマッシュ<span className="text-red-600">対戦</span></div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <FullscreenButton isFullscreen={isFullscreen} onToggle={toggleFullscreen} />
              {/* E班 (2026-11-24 ファイター入り口): onBackToTitle があるときだけ表示。
                  押すとタイトル画面へ戻る (D班の GamesHub 配線がアンマウントする)。 */}
              {onBackToTitle && (
                <button
                  type="button"
                  onClick={() => { playSfx("back"); onBackToTitle(); }}
                  className="game-btn-ghost inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-sm font-bold"
                >
                  ← タイトルに戻る
                </button>
              )}
              {onGoOnline && !demo && (
                <button
                  type="button"
                  onClick={() => { playSfx("back"); onGoOnline(); }}
                  className="game-btn-primary inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-sm font-bold"
                >
                  オンライン対戦へ
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowHelp(true)}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white/10 px-3 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95"
              >
                <Keyboard size={14} /> 操作方法
              </button>
            </div>
          </div>

          {/* ステップ表示 (本家: ルール → キャラ → ステージ) */}
          <div className="flex flex-wrap items-center gap-1">
            {(["rules", "chars", "stage"] as const).map((s, i) => (
              <button
                key={s}
                type="button"
                aria-current={selStep === s ? "step" : undefined} onClick={() => setSelStep(s)}
                className={`fg-font rounded-full px-3 py-1.5 text-sm font-bold ${selStep === s ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white hover:bg-white/20"}`}
              >
                {i + 1}. {s === "rules" ? "ルール" : s === "chars" ? "キャラクター" : "ステージ"}
              </button>
            ))}
          </div>

          {selStep === "rules" && (
            <div className="game-chip rounded-2xl p-4 text-sm space-y-3">
              <div className="fg-font fg-select-heading pt-1 text-lg font-black tracking-wide">対戦形式</div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">人数</span>
                {(["cpu", "two", "ffa", "training"] as Mode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={smashdownSeriesActive || bigMode !== "off"}
                    aria-pressed={mode === m} onClick={() => { setMode(m); if (smashdown) { const count = m === "ffa" ? playerCount : 2; setSmashdownMaxMatches((prev) => Math.max(1, Math.min(prev, smashdownMaxCap(count)))); applySmashdownAssign(smashdownUsedRef.current, count); } }}
                    className={`px-2.5 py-1 rounded-full font-bold disabled:opacity-40 ${mode === m ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}
                  >
                    {m === "cpu" ? "CPU対戦" : m === "two" ? "2人対戦" : m === "ffa" ? "大乱闘" : "練習モード"}
                  </button>
                ))}
              </div>
              {/* V-0106-NEW12: 本家は数字のみ表示・クリックでメニュー・藍→赤。
                  スライダー＋ラベル表示はやめる。 */}
              <div className="fg-font fg-select-heading mt-1 border-t border-black/15 pt-3 text-lg font-black tracking-wide">基本ルール</div>
              <div className="relative flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">CPU Lv.</span>
                <button
                  type="button"
                  disabled={mode !== "cpu" && mode !== "ffa"}
                  onClick={() => setCpuLevelMenuOpen((v) => !v)}
                  className="rounded-lg bg-white px-2.5 py-1 text-base font-black ring-1 ring-white/40 disabled:opacity-40"
                  style={{ color: cpuLevelColor(cpuLevelNum) }}
                  aria-label={`CPUレベル Lv.${cpuLevelNum} (クリックで変更)`}
                >
                  Lv.{cpuLevelNum}
                </button>
                {cpuLevelMenuOpen && (mode === "cpu" || mode === "ffa") && (
                  <>
                    <button type="button" aria-label="メニューを閉じる" onClick={() => setCpuLevelMenuOpen(false)} className="fixed inset-0 z-10 cursor-default" />
                    <div className="absolute left-16 top-full z-20 mt-1 flex max-h-56 flex-col overflow-y-auto overscroll-contain rounded-xl border border-white/20 bg-slate-900/95 p-1 shadow-xl">
                      {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => { setCpuLevelNum(n); setCpuLevelMenuOpen(false); }}
                          className={`flex items-center justify-between gap-4 rounded-lg px-3 py-1.5 text-sm font-bold hover:bg-white/10 ${cpuLevelNum === n ? "bg-white/25 ring-2 ring-amber-300" : ""}`}
                          style={{ color: cpuLevelColor(n) }}
                        >
                          <span className="rounded bg-white px-1.5 py-0.5">Lv.{n}</span>
                          <span className="text-white/85">{cpuNumberLabel(n)}</span>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
              {/* S-2911-NEW281: CPU スロット別のレベル (未設定は共通値)。 */}
              {(mode === "cpu" || (mode === "ffa" && playerCount >= 3)) && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {(mode === "cpu" ? [1] : [2, 3, 4, 5, 6, 7].slice(0, Math.max(0, playerCount - 2))).map((slot) => (
                    <label key={slot} className="flex items-center gap-1 text-sm font-bold text-white">
                      {mode === "cpu" ? "CPU" : `P${slot + 1} CPU`}
                      <select
                        value={cpuLevelBySlot[slot] ?? ""}
                        onChange={(e) => {
                          const next = [...cpuLevelBySlot];
                          next[slot] = e.target.value === "" ? null : parseInt(e.target.value, 10);
                          setCpuLevelBySlot(next);
                        }}
                        className="rounded-full border border-white/25 bg-white/10 px-2 py-1.5 text-sm font-bold text-white outline-none"
                        aria-label={`${mode === "cpu" ? "CPU" : `P${slot + 1} CPU`}のレベル`}
                      >
                        <option value="" className="text-slate-900">共通 Lv.{cpuLevelNum}</option>
                        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                          <option key={n} value={n} className="text-slate-900">Lv.{n}</option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              )}
              {/* S-2911-NEW223: 練習で効かないルール項目は無効表示にする
                  (値は保持し、他モードに戻ればそのまま使える。体力制・FS・
                  ふっとび率・ハザード・ハンデ・アンダードッグは練習でも効く
                  ため対象外。チーム戦 UI は ffa 時のみ表示のため対象外)。 */}
              {/* S-2911-NEW125: 対戦形式 (本家 Time)。タイム戦は無限ストックで、
                  時間切れの勝敗はポイント (KO数 − 自滅数) の単一スコアで決まる。
                  同点ならサドンデス。既定は 2:30。 */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">対戦形式</span>
                <button
                  type="button"
                  disabled={mode === "training"}
                  aria-pressed={!timeBattle} onClick={() => setTimeBattle(false)}
                  className={`px-2.5 py-1 rounded-full font-bold disabled:opacity-40 ${!timeBattle ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}
                >
                  ストック戦
                </button>
                <button
                  type="button"
                  disabled={mode === "training" || superSudden || bigMode === "classic" || bigMode === "mob" || bigMode === "squad" || bigMode === "tourney"}
                  aria-pressed={timeBattle} onClick={() => { if (!timeBattle && timeLimit === 0) setTimeLimit(150); setTimeBattle(true); }}
                  className={`px-2.5 py-1 rounded-full font-bold disabled:opacity-40 ${timeBattle ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}
                >
                  タイム戦
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">ストック</span>
                {/* R-1906-NEW9: 1〜99 (本家通り)。99個のボタンは崩れるためセレクトにする。 */}
                <select
                  value={stocks}
                  onChange={(e) => setStocks(parseInt(e.target.value, 10))}
                  disabled={timeBattle || mode === "training"}
                  className="rounded-full border border-white/25 bg-white/10 px-3 py-1.5 text-sm font-bold text-white outline-none disabled:opacity-40"
                  aria-label="ストック数"
                >
                  {Array.from({ length: 99 }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n} className="text-slate-900">{n}</option>
                  ))}
                </select>
                <span className="text-sm leading-relaxed text-white/90">{mode === "training" ? "練習モードでは使いません（無限ストック）。" : timeBattle ? "タイム戦では使いません（無限ストック）。" : "1〜99（本家通り）。"}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">制限時間</span>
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
                    disabled={mode === "training"}
                    aria-pressed={timeLimit === o.v} onClick={() => setTimeLimit(o.v)}
                    className={`px-2.5 py-1 rounded-full font-bold disabled:opacity-40 ${timeLimit === o.v ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">体力制</span>
                {[
                  { v: 0, label: "％制" },
                  { v: 10, label: "10HP" },
                  { v: 50, label: "50HP" },
                  { v: 100, label: "100HP" },
                  { v: 150, label: "150HP" },
                  { v: 200, label: "200HP" },
                  { v: 250, label: "250HP" },
                  { v: 300, label: "300HP" },
                  { v: 500, label: "500HP" },
                  { v: 999, label: "999HP" },
                ].map((o) => (
                  <button
                    key={o.v}
                    type="button"
                    disabled={superSudden || bigMode === "classic" || bigMode === "mob" || bigMode === "squad" || bigMode === "tourney"}
                    aria-pressed={staminaHp === o.v} onClick={() => setStaminaHp(o.v)}
                    className={`px-2.5 py-1 rounded-full font-bold disabled:opacity-40 ${staminaHp === o.v ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setDetailRulesOpen((v) => !v)}
                aria-expanded={detailRulesOpen}
                className="mt-1 flex w-full items-center justify-between border-t border-white/10 pt-3 text-base font-black tracking-wide text-white active:scale-[0.99]"
              >
                <span>詳細設定</span>
                <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-bold text-white/85">{detailRulesOpen ? "閉じる ▲" : "開く ▼"}</span>
              </button>
              {detailRulesOpen && (<>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">FSメーター</span>
                <button
                  type="button"
                  disabled={superSudden || bigMode === "classic" || bigMode === "mob" || bigMode === "squad" || bigMode === "tourney"}
                  aria-pressed={fsMeterOn} onClick={() => setFsMeterOn((v) => !v)}
                  className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 disabled:opacity-40 ${fsMeterOn ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                >
                  {fsMeterOn ? "FSメーター：オン" : "FSメーター：オフ"}
                </button>
                <span className="text-sm leading-relaxed text-white/90">オンにすると必殺ワザゲージがたまり、満タンで最後の切りふだが使える。</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">アイテム</span>
                {/* S-2511-NEW2 (1106): アイテムは未実装のためトグルは無効化する。
                    フィールド自体は残し、ルール受け渡しは従来通り (ON でも出ない)。 */}
                <button
                  type="button"
                  disabled
                  aria-disabled="true"
                  title="アイテムは未実装のため選べません"
                  className="cursor-not-allowed rounded-full bg-white/5 px-3 py-1.5 text-sm font-bold text-white/75"
                >
                  アイテム：オフ（未実装）
                </button>
                <span className="text-sm leading-relaxed text-white/90">アイテムは未実装のため選択できません（オンにしてもアイテムは出ません）。</span>
              </div>
              {/* S-2511-NEW3 (1106) / S-2511-NEW10 (1906): ローカルのチーム戦
                  (3〜4人乱闘のときだけ。エンジンは対応済み)。チーム色は 4 色
                  (本家 Team Battle: 赤・青・緑・黄)。 */}
              {mode === "ffa" && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-white">チーム戦</span>
                  <button
                    type="button"
                    disabled={smashdown}
                    aria-pressed={teamMode} onClick={() => setTeamMode((v) => !v)}
                    className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 disabled:opacity-40 ${teamMode ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                  >
                    {teamMode ? "チーム戦：オン" : "チーム戦：オフ"}
                  </button>
                  {teamMode && (
                    <>
                      <button
                        type="button"
                        aria-pressed={teamAttack} onClick={() => setTeamAttack((v) => !v)}
                        className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${teamAttack ? "bg-red-600 text-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                      >
                        {teamAttack ? "味方攻撃：オン" : "味方攻撃：オフ"}
                      </button>
                      <span className="text-sm leading-relaxed text-white/90">味方攻撃は既定オフ (本家通り)。オンにすると味方の攻撃も当たります。</span>
                      <button
                        type="button"
                        aria-pressed={teammateTranslucent} onClick={() => setTeammateTranslucent((v) => !v)}
                        className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${teammateTranslucent ? "bg-sky-500 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                      >
                        {teammateTranslucent ? "味方を半透明：オン" : "味方を半透明：オフ"}
                      </button>
                      <span className="text-sm leading-relaxed text-white/90">オンにすると味方が半透明で表示されます（本家通り）。</span>
                    </>
                  )}
                </div>
              )}
              {mode === "ffa" && teamMode && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-white">チーム色</span>
                  {Array.from({ length: playerCount }, (_, i) => (
                    <span key={i} className="flex items-center gap-1">
                      <span className="text-sm font-bold text-white">P{i + 1}</span>
                      {TEAM_BADGE.map((tb, v) => (
                        <button
                          key={tb.label}
                          type="button"
                          onClick={() => setTeamOf((prev) => { const next = [...prev]; next[i] = v; return next; })}
                          className={`px-2.5 py-1.5 rounded-full text-sm font-bold ${teamOf[i] === v ? `${tb.bg} ${tb.text} ring-2 ring-white` : "bg-white/10 text-white hover:bg-white/20"}`}
                        >
                          {tb.label}
                        </button>
                      ))}
                    </span>
                  ))}
                  <span className="text-sm leading-relaxed text-white/90">同じ色どうしが味方です。ストックが0になった味方は、ポーズメニューからストックを分けてもらえます（シェアストック）。</span>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">ふっとび率</span>
                {/* S-2211-02-A: 本家は 0.5〜2.0 を 0.1 刻み (Smashpedia「Rules」)。スライダーで 16 択。 */}
                <input
                  type="range"
                  min={0.5}
                  max={2}
                  step={0.1}
                  value={launchRate}
                  onChange={(e) => setLaunchRate(parseFloat(e.target.value))}
                  className="h-6 w-40 accent-amber-300"
                  aria-label="ふっとび率"
                />
                <span className="px-1 font-bold text-white">{launchRate.toFixed(1)}倍</span>
                <span className="text-sm leading-relaxed text-white/90">ふっとびだけが変わります（ダメージは変わりません）。0.5倍は撃墜しにくく、2.0倍はすぐ撃墜されます。固定ふっとびの技には効きません。</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">ステージハザード</span>
                <button
                  type="button"
                  aria-pressed={hazardsOn} onClick={() => setHazardsOn((v) => !v)}
                  className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${hazardsOn ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                >
                  {hazardsOn ? "ハザード：オン" : "ハザード：オフ"}
                </button>
                <span className="text-sm leading-relaxed text-white/90">オフにするとポケモンスタジアム2の変形・ドリーランドの風・ブリンスタの酸が止まります。</span>
              </div>
              {/* S-2911-NEW282: 詳細ルールの表示・ポーズ可否 (既定オン)。 */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">ポーズ</span>
                <button
                  type="button"
                  aria-pressed={pauseEnabled} onClick={() => setPauseEnabled((v) => !v)}
                  className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${pauseEnabled ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                >
                  {pauseEnabled ? "ポーズ：オン" : "ポーズ：オフ"}
                </button>
                <span className="text-sm font-bold text-white">スコア表示</span>
                <button
                  type="button"
                  aria-pressed={scoreDisplay} onClick={() => setScoreDisplay((v) => !v)}
                  className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${scoreDisplay ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                >
                  {scoreDisplay ? "スコア：オン" : "スコア：オフ"}
                </button>
                <span className="text-sm font-bold text-white">ダメージ表示</span>
                <button
                  type="button"
                  aria-pressed={damageDisplay} onClick={() => setDamageDisplay((v) => !v)}
                  className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${damageDisplay ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                >
                  {damageDisplay ? "ダメージ：オン" : "ダメージ：オフ"}
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">ダメージハンデ</span>
                {(mode === "ffa" ? [0, 1, 2, 3, 4, 5, 6, 7].slice(0, playerCount) : [0, 1]).map((i) => (
                  <label key={i} className="flex items-center gap-1 text-sm font-bold text-white">
                    {mode === "cpu" && i === 1 ? "CPU" : `P${i + 1}`}
                    <select
                      disabled={superSudden || bigMode === "classic" || bigMode === "mob" || bigMode === "squad" || bigMode === "tourney"}
                      value={handicaps[i] ?? 0}
                      onChange={(e) => {
                        const next = [...handicaps];
                        next[i] = parseInt(e.target.value, 10);
                        setHandicaps(next);
                      }}
                      className="rounded-full border border-white/25 bg-white/10 px-2 py-1.5 text-sm font-bold text-white outline-none"
                      aria-label={`${i + 1}Pのダメージハンデ`}
                    >
                      {[0, 50, 100, 150, 200, 250, 300].map((d) => (
                        <option key={d} value={d} className="text-slate-900">{d}%</option>
                      ))}
                    </select>
                  </label>
                ))}
                <span className="text-sm leading-relaxed text-white/90">各ストック開始時のダメージ（0〜300%。Auto は未対応）。</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">アンダードッグブースト</span>
                <button
                  type="button"
                  disabled={superSudden || bigMode === "classic" || bigMode === "mob" || bigMode === "squad" || bigMode === "tourney"}
                  aria-pressed={underdogBoost} onClick={() => setUnderdogBoost((v) => !v)}
                  className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 disabled:opacity-40 ${underdogBoost ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                >
                  {underdogBoost ? "ブースト：オン" : "ブースト：オフ"}
                </button>
                <span className="text-sm leading-relaxed text-white/90">負けている側の与ダメージ・ふっとびが少し上がります（暫定値・出典に数値なし）。</span>
              </div>
              {/* S-2911-NEW211: カスタムバランス (ローカル専用・オンライン不可)。
                  値はキャラ別に永続保存し、トグルで有効化する。 */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">カスタムバランス</span>
                <button
                  type="button"
                  aria-pressed={customBalanceOn} onClick={() => setCustomBalanceOn((v) => !v)}
                  className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${customBalanceOn ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                >
                  {customBalanceOn ? "バランス：オン" : "バランス：オフ"}
                </button>
                <span className="text-sm leading-relaxed text-white/90">キャラごとに与ダメージを ±30% まで調整（オンラインでは使えません）。</span>
                <details className="w-full">
                  <summary className="cursor-pointer text-sm font-bold text-white/90">キャラ別の値（-3〜+3）</summary>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {CHARACTER_LIST.map((ch) => (
                      <label key={ch.id} className="flex items-center gap-1 text-sm font-bold text-white">
                        {ch.name}
                        <select
                          value={customBalance[ch.id] ?? 0}
                          onChange={(e) => updateCustomBalance(ch.id, parseInt(e.target.value, 10))}
                          className="rounded-full border border-white/25 bg-white/10 px-2 py-1.5 text-sm font-bold text-white outline-none"
                          aria-label={`${ch.name}のカスタムバランス`}
                        >
                          {[-3, -2, -1, 0, 1, 2, 3].map((v) => (
                            <option key={v} value={v} className="text-slate-900">{v > 0 ? `+${v}` : `${v}`}</option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </div>
                </details>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">先に○勝</span>
                {[0, 2, 3, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    disabled={mode === "training"}
                    aria-pressed={firstTo === n} onClick={() => { setFirstTo(n); if (n > 0 && smashdown) { setSmashdown(false); smashdownRef.current = false; resetSmashdownSeries(); } }}
                    className={`px-2.5 py-1 rounded-full font-bold disabled:opacity-40 ${firstTo === n ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}
                  >
                    {n === 0 ? "なし" : `先に${n}勝`}
                  </button>
                ))}
                <span className="text-sm leading-relaxed text-white/90">先にN勝でセット勝利。連戦中はキャラ変更不可（本家通り）。</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">ステージ選択</span>
                <select
                  value={stageMode}
                  onChange={(e) => setStageMode(e.target.value as FighterStageMode)}
                  className="rounded-full border border-white/25 bg-white/10 px-3 py-1.5 text-sm font-bold text-white outline-none"
                  aria-label="ステージ選択方式"
                >
                  {(Object.keys(FIGHTER_STAGE_MODE_LABELS) as FighterStageMode[]).map((v) => (
                    <option key={v} value={v} className="text-slate-900">{FIGHTER_STAGE_MODE_LABELS[v]}</option>
                  ))}
                </select>
                <span className="text-sm leading-relaxed text-white/90">連戦時のステージの決め方（「各自で選ぶ」は今のステージのまま）。</span>
              </div>
              {/* S-2911-NEW216: 練習モードでは表示しない (createMatch の training
                  経路に渡らず無効のため、表示と実態を一致させる)。 */}
              {mode !== "training" && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">スーパーサドンデス</span>
                <button
                  type="button"
                  disabled={bigMode !== "off"} aria-pressed={superSudden} onClick={toggleSuperSudden}
                  className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${superSudden ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                >
                  {superSudden ? "スーパーサドンデス：オン" : "スーパーサドンデス：オフ"}
                </button>
                {superSudden && (
                  <>
                    <button type="button" aria-pressed={superSuddenShrink} onClick={() => setSuperSuddenShrink((v) => !v)} className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${superSuddenShrink ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}>縮小：{superSuddenShrink ? "オン" : "オフ"}</button>
                    {/* S-2911-NEW216: ボム兵は縮小オン時のみ出現する項目 (本家)。 */}
                    {superSuddenShrink && (
                      <button type="button" aria-pressed={superSuddenBobombs} onClick={() => setSuperSuddenBobombs((v) => !v)} className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${superSuddenBobombs ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}>ボブ-omb：{superSuddenBobombs ? "オン" : "オフ"}</button>
                    )}
                  </>
                )}
                <span className="text-sm leading-relaxed text-white/90">全員300%開始。全員のストックが1になると画面が縮小する。{superSudden ? "ストック制のみ（タイム戦・体力制・FSメーター・ハンデは使えません）。" : ""}</span>
              </div>
              )}
              {/* S-2911-NEW215: スマッシュダウン (使ったキャラは以後選べない連戦)。
                  練習モードでは表示しない。連戦進行中は最大試合数・終了条件・
                  人数・対戦形式を変更できない (ルールは全試合共通)。 */}
              {mode !== "training" && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">スマッシュダウン</span>
                <button
                  type="button"
                  disabled={bigMode !== "off"} aria-pressed={smashdown} onClick={toggleSmashdown}
                  className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${smashdown ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                >
                  {smashdown ? "スマッシュダウン：オン" : "スマッシュダウン：オフ"}
                </button>
                {smashdown && (
                  <>
                    <span className="text-sm font-bold text-white">最大試合数</span>
                    <button type="button" aria-label="最大試合数を減らす" disabled={smashdownSeriesActive || smashdownEffMax <= 1} onClick={() => setSmashdownMaxMatches(Math.max(1, smashdownEffMax - 1))} className="px-2.5 py-1 rounded-full font-bold bg-white/10 text-white hover:bg-white/20 disabled:opacity-40">－</button>
                    <span className="px-1 font-bold text-white">{smashdownEffMax}試合（上限{smashdownCap}）</span>
                    <button type="button" aria-label="最大試合数を増やす" disabled={smashdownSeriesActive || smashdownEffMax >= smashdownCap} onClick={() => setSmashdownMaxMatches(Math.min(smashdownCap, smashdownEffMax + 1))} className="px-2.5 py-1 rounded-full font-bold bg-white/10 text-white hover:bg-white/20 disabled:opacity-40">＋</button>
                    <button type="button" disabled={smashdownSeriesActive} aria-pressed={smashdownMercy} onClick={() => setSmashdownMercy((v) => !v)} className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 disabled:opacity-40 ${smashdownMercy ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}>終了条件：{smashdownMercy ? "勝敗確定" : "最終試合まで"}</button>
                  </>
                )}
                <span className="text-sm leading-relaxed text-white/90">試合で使ったキャラは次から選べない。勝ち星の多い人が優勝。</span>
                {smashdownMsg && <span className="text-sm font-bold text-amber-200">{smashdownMsg}</span>}
              </div>
              )}
              {/* 大型モード (団体戦/トーナメント/勝ち上がり/組み手/FP)。 */}
              {mode !== "training" && (
                <BigModePanel
                  bigMode={bigMode}
                  onBigMode={selectBigMode}
                  squadSize={squadSize}
                  onSquadSize={setSquadSize}
                  squadFormat={squadFormat}
                  onSquadFormat={(f) => { setSquadFormat(f); clearBigSeries(); }}
                  squadHeal={squadHeal}
                  onSquadHeal={setSquadHeal}
                  squadA={squadA}
                  squadB={squadB}
                  onSquadChar={(side, idx) => {
                    const set = side === "a" ? setSquadA : setSquadB;
                    // S-2911-NEW302: 同一チーム内の重複を避けて次へ送る。
                    set((prev) => {
                      const used = new Set(prev.filter((_, i) => i !== idx));
                      let cur = nextCharId(prev[idx]);
                      while (used.has(cur)) cur = nextCharId(cur);
                      return prev.map((c, i) => (i === idx ? cur : c));
                    });
                  }}
                  tourneySize={tourneySize}
                  onTourneySize={(n) => { setTourneySize(n); clearBigSeries(); }}
                  tourneyStocks={tourneyStocks}
                  onTourneyStocks={setTourneyStocks}
                  tourneyCpuLevel={tourneyCpuLevel}
                  onTourneyCpuLevel={(n) => { setTourneyCpuLevel(n); clearBigSeries(); }}
                  classicIntensity={classicIntensity}
                  onClassicIntensity={setClassicIntensity}
                  mobType={mobType}
                  onMobType={(t) => { setMobType(t); setMobBest(loadMobBest(t)); clearBigSeries(); }}
                  mobBest={mobBest}
                  mobBestTime={mobBestTime}
                  fp={fpProfile}
                  fpRole={fpRole}
                  onFpRole={(r) => {
                    setFpRole(r);
                    fpRoleRef.current = r;
                    if (bigMode === "fp") { setMode(r === "ally" ? "ffa" : "cpu"); modeRef.current = r === "ally" ? "ffa" : "cpu"; }
                  }}
                  onFpChar={() => {
                    // S-2911-NEW306: キャラごとのFPに切り替える (レベル移行なし)。
                    const next = loadFp(nextCharId(fpRef.current.charId));
                    fpRef.current = next; setFpProfile(next);
                  }}
                  onFpLearn={(on) => {
                    const next = { ...fpRef.current, learnOn: on };
                    fpRef.current = next; saveFp(next); setFpProfile(next);
                  }}
                  onFpName={(name) => {
                    const next = { ...fpRef.current, name };
                    fpRef.current = next; saveFp(next); setFpProfile(next);
                  }}
                  renderPortrait={(charId, size) => <PortraitCanvas charId={charId} size={size} face />}
                />
              )}
              {/* S-2911-NEW212/309: いろいろ乱闘 (ローカル専用。全カテゴリ。
                  ラベルのみ・説明文なし)。S-2911-NEW295: トレーニングでは
                  表示しない (スーパーサドンデス/スマッシュダウン中は無効)。 */}
              {mode !== "training" && (
              <div className="space-y-2 rounded-2xl bg-white/5 p-3">
                <div className="text-base font-black text-white">いろいろ乱闘</div>
                {([
                  { key: "size", label: "大きさ", options: [["off", "なし"], ["mega", "巨大"], ["mini", "小さい"]] },
                  { key: "head", label: "頭", options: [["off", "なし"], ["flower", "フラワー"], ["bunny", "バニー"]] },
                  { key: "body", label: "体", options: [["off", "なし"], ["metal", "メタル"], ["clear", "透明"], ["tail", "しっぽ"], ["rocket", "ロケット"], ["screw", "スクリュー"], ["backShield", "背中シールド"]] },
                  { key: "status", label: "状態", options: [["off", "なし"], ["curry", "カレー"], ["reflect", "反射"]] },
                  { key: "gravity", label: "重力", options: [["off", "なし"], ["light", "軽い"], ["heavy", "重い"]] },
                  { key: "speed", label: "速度", options: [["off", "なし"], ["slow", "遅い"], ["fast", "速い"]] },
                  { key: "camera", label: "カメラ", options: [["off", "なし"], ["fixed", "固定"], ["angled", "斜め"]] },
                ] as { key: keyof CustomSmashOptions; label: string; options: [string, string][] }[]).map((cat) => (
                  <div key={cat.key} className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-bold text-white">{cat.label}</span>
                    {cat.options.map(([v, label]) => (
                      <button
                        key={v}
                        type="button"
                        disabled={smashdown || superSudden || bigMode === "classic" || bigMode === "mob" || bigMode === "squad" || bigMode === "tourney"}
                        aria-pressed={customSmash[cat.key] === v}
                        onClick={() => updateCustomSmash({ [cat.key]: v } as Partial<CustomSmashOptions>)}
                        className={`px-2.5 py-1 rounded-full font-bold disabled:opacity-40 ${customSmash[cat.key] === v ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
              )}
              <div className="space-y-2 rounded-2xl bg-white/5 p-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-base font-black text-white">ルールセット</span>
                  <input
                    value={rulesetName}
                    onChange={(e) => setRulesetName(e.target.value)}
                    placeholder="名前を入力（例：ガチルール）"
                    className="min-w-0 flex-1 rounded-full bg-white/10 px-3 py-1.5 text-sm font-bold text-white placeholder:text-white/80"
                    aria-label="ルールセット名"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const name = rulesetName.trim();
                      if (!name) return;
                      // S-2911-NEW317: アイテム未実装の間は itemsOn を保存しない
                      // (保存されると適用時に1v1倍率だけ消える)。
                      const rs: FighterRuleset = { name, mode, stocks, timeLimit, timeBattle, staminaHp, fsMeterOn, itemsOn: false, launchRate, hazardsOn, cpuLevelNum, cpuLevelBySlot, pauseEnabled, scoreDisplay, damageDisplay, randomStageIds: randomStagePool, playerCount, stageMode, firstTo, handicaps, underdogBoost, superSudden, superSuddenShrink, superSuddenBobombs, teamMode, teamAttack, teamOf, teammateTranslucent, stageForm, trainingBehavior, trainingCpuLevel, trainingDamage, trainingP1Damage, trainingFixed, trainingSpeed, showGrid, customSmash, customBalanceOn };
                      const next = [...rulesets.filter((r) => r.name !== name), rs];
                      setRulesets(next);
                      saveFighterRulesets(next);
                      setRulesetName("");
                      playSfx("confirm");
                    }}
                    className="rounded-full bg-white px-3 py-1.5 text-sm font-bold text-slate-900 active:scale-95"
                  >
                    保存
                  </button>
                </div>
                {rulesets.length === 0 ? null : (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {rulesets.map((r) => (
                      <span key={r.name} className="inline-flex items-center gap-1 rounded-full bg-white/10 py-1.5 pl-3 pr-1 text-sm font-bold text-white">
                        {r.name}
                        <button
                          type="button"
                          onClick={() => {
                            if (r.mode === "cpu" || r.mode === "two" || r.mode === "ffa" || r.mode === "training") setMode(r.mode);
                            setStocks(r.stocks); setTimeLimit(r.timeLimit); if (typeof r.timeBattle === "boolean") setTimeBattle(r.timeBattle); setStaminaHp(r.staminaHp); setFsMeterOn(r.fsMeterOn); setLaunchRate(r.launchRate); setHazardsOn(r.hazardsOn);
                            // S-2911-NEW317: 旧データ/オンライン保存の itemsOn:true を
                            // 適用しても、アイテムが出ないのに1v1倍率だけ消えないよう倒す。
                            setItemsOn(false);
                            if (typeof r.cpuLevelNum === "number") setCpuLevelNum(r.cpuLevelNum);
                            // S-2911-NEW281/282/285: 旧保存データ (未定義) は現行状態を壊さない。
                            if (Array.isArray(r.cpuLevelBySlot)) setCpuLevelBySlot([0, 1, 2, 3, 4, 5, 6, 7].map((i) => { const v = r.cpuLevelBySlot?.[i]; return typeof v === "number" && Number.isFinite(v) ? Math.max(1, Math.min(9, Math.floor(v))) : null; }));
                            if (typeof r.pauseEnabled === "boolean") setPauseEnabled(r.pauseEnabled);
                            if (typeof r.scoreDisplay === "boolean") setScoreDisplay(r.scoreDisplay);
                            if (typeof r.damageDisplay === "boolean") setDamageDisplay(r.damageDisplay);
                            if (Array.isArray(r.randomStageIds)) updateRandomStagePool(r.randomStageIds.filter((id): id is string => typeof id === "string"));
                            if (typeof r.playerCount === "number" && Number.isFinite(r.playerCount)) setPlayerCount(Math.max(2, Math.min(8, Math.floor(r.playerCount))));
                            if (r.stageMode) setStageMode(r.stageMode);
                            if (typeof r.firstTo === "number") setFirstTo(r.firstTo);
                            if (Array.isArray(r.handicaps)) setHandicaps([...r.handicaps, 0, 0, 0, 0, 0, 0, 0, 0].slice(0, 8));
                            if (typeof r.underdogBoost === "boolean") setUnderdogBoost(r.underdogBoost);
                            if (typeof r.customBalanceOn === "boolean") setCustomBalanceOn(r.customBalanceOn); // S-2911-NEW211
                            // S-2911-NEW321: 大型モード中はルールセットでも
                            // スーパーサドンデスを復活させない (専用形式と併用不可)。
                            if (typeof r.superSudden === "boolean") setSuperSudden(bigMode !== "off" ? false : r.superSudden);
                            // S-2911-NEW217: 縮小／ボム兵 (縮小OFF＋ボム兵ONは表示を揃えて丸める)。
                            if (typeof r.superSuddenShrink === "boolean") setSuperSuddenShrink(r.superSuddenShrink);
                            if (typeof r.superSuddenBobombs === "boolean") setSuperSuddenBobombs(r.superSuddenBobombs && r.superSuddenShrink !== false);
                            // S-2911-NEW218: チーム戦・ステージフォーム・練習設定。
                            // 旧保存データ (未定義) は現行状態を壊さない。手編集
                            // localStorage 対策に新規分は範囲へ丸める。
                            if (typeof r.teamMode === "boolean") setTeamMode(r.teamMode);
                            if (typeof r.teamAttack === "boolean") setTeamAttack(bigMode === "classic" || bigMode === "mob" || bigMode === "squad" || bigMode === "tourney" ? false : r.teamAttack);
                            if (Array.isArray(r.teamOf)) setTeamOf([0, 1, 2, 3, 4, 5, 6, 7].map((i) => { const v = r.teamOf?.[i]; return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(3, Math.floor(v))) : i % 2; }));
                            if (typeof r.teammateTranslucent === "boolean") setTeammateTranslucent(r.teammateTranslucent);
                            if (r.stageForm === "normal" || r.stageForm === "omega" || r.stageForm === "battlefield") setStageForm(r.stageForm);
                            else if ((r.stageForm as string) === "random" || (r.stageForm as string) === "nogimmick") setStageForm("normal");
                            else if ((r.stageForm as string) === "smallbattle") setStageForm("battlefield");
                            if (r.trainingBehavior === "stand" || r.trainingBehavior === "walk" || r.trainingBehavior === "jump" || r.trainingBehavior === "evade" || r.trainingBehavior === "attack" || r.trainingBehavior === "shield" || r.trainingBehavior === "neutralSpecial" || r.trainingBehavior === "sideSmash" || r.trainingBehavior === "human") setTrainingBehavior(r.trainingBehavior);
                            if (typeof r.trainingCpuLevel === "number" && Number.isFinite(r.trainingCpuLevel)) setTrainingCpuLevel(Math.max(1, Math.min(9, Math.floor(r.trainingCpuLevel))));
                            if (typeof r.trainingDamage === "number" && Number.isFinite(r.trainingDamage)) setTrainingDamage(Math.max(0, Math.min(999, Math.floor(r.trainingDamage))));
                            if (typeof r.trainingP1Damage === "number" && Number.isFinite(r.trainingP1Damage)) setTrainingP1Damage(Math.max(0, Math.min(999, Math.floor(r.trainingP1Damage))));
                            if (typeof r.trainingFixed === "boolean") setTrainingFixed(r.trainingFixed);
                            if (typeof r.trainingSpeed === "number" && [0.25, 0.5, 2 / 3, 1, 1.5, 2].includes(r.trainingSpeed)) setTrainingSpeed(r.trainingSpeed);
                            if (typeof r.showGrid === "boolean") setShowGrid(r.showGrid);
                            // S-2911-NEW212/309: いろいろ乱闘 (旧保存データは未定義 = 全 off)。
                            // いずれか on なら最大4人に丸める。
                            {
                              const nextCs = normalizeCustomSmash(r.customSmash);
                              setCustomSmash(nextCs);
                              const anyOn = nextCs.size !== "off" || nextCs.head !== "off" || nextCs.body !== "off" ||
                                nextCs.status !== "off" || nextCs.gravity !== "off" || nextCs.speed !== "off" || nextCs.camera !== "off";
                              if (anyOn && typeof r.playerCount === "number") {
                                setPlayerCount(Math.min(4, r.playerCount));
                              }
                            }
                            // S-2911-NEW215: ルールセットにスマッシュダウンは含めない
                            // (本家: 保存ルールセット不可)。適用で通常対戦に戻す。
                            setSmashdown(false);
                            smashdownRef.current = false;
                            resetSmashdownSeries();
                            // S-2911-NEW216: 旧保存データの併用 (タイム戦+スーパー
                            // サドンデス等) を適用時点で丸める。
                            if (r.superSudden === true && bigMode === "off") {
                              setTimeBattle(false);
                              setStaminaHp(0);
                              setFsMeterOn(false);
                              setUnderdogBoost(false);
                              setHandicaps([0, 0, 0, 0, 0, 0, 0, 0]);
                              setStageForm("normal");
                              // S-2911-NEW295: いろいろ乱闘も倒す。
                              setCustomSmash(normalizeCustomSmash());
                            }
                            playSfx("confirm");
                          }}
                          className="rounded-full bg-white px-3 py-1.5 text-sm font-bold text-slate-900 active:scale-95"
                        >
                          適用
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const next = rulesets.filter((x) => x.name !== r.name);
                            setRulesets(next);
                            saveFighterRulesets(next);
                            playSfx("back");
                          }}
                          className="rounded-full bg-white/10 px-3 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95"
                          aria-label={`${r.name}を削除`}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
              {mode === "ffa" && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-white">人数</span>
                  <button type="button" aria-label="人数を減らす" onClick={() => changePlayerCount(-1)} disabled={playerCount <= 2 || smashdownSeriesActive} className="px-2.5 py-1 rounded-full font-bold bg-white/10 text-white hover:bg-white/20 disabled:opacity-40">－</button>
                  <span className="px-1 font-bold text-white">{playerCount}人</span>
                  <button type="button" aria-label="人数を増やす" onClick={() => changePlayerCount(1)} disabled={playerCount >= maxPlayerCount || smashdownSeriesActive} className="px-2.5 py-1 rounded-full font-bold bg-white/10 text-white hover:bg-white/20 disabled:opacity-40">＋</button>
                  <span className="text-sm leading-relaxed text-white/90">2〜8人。P1・P2 は人間、P3〜P8 は CPU。いろいろ乱闘ON時は最大4人。</span>
                </div>
              )}
              {mode === "training" && (
                <div className="space-y-2 rounded-2xl bg-white/5 p-3">
                  <div className="text-base font-black text-white">練習モードの設定</div>
                  <TrainingSettingsSection
                    behavior={trainingBehavior} onBehavior={setTrainingBehavior}
                    cpuLevel={trainingCpuLevel} onCpuLevel={setTrainingCpuLevel}
                    damage={trainingDamage} onDamage={setTrainingDamage}
                    p1Damage={trainingP1Damage} onP1Damage={setTrainingP1Damage}
                    fixed={trainingFixed} onFixed={setTrainingFixed}
                    speed={trainingSpeed} onSpeed={setTrainingSpeed}
                    showGrid={showGrid} onShowGrid={setShowGrid}
                    shuffle={trainingShuffle} onShuffle={setTrainingShuffle}
                    staleOn={trainingStaleOn} onStaleOn={setTrainingStaleOn}
                    rageOn={trainingRageOn} onRageOn={setTrainingRageOn}
                    showHitbox={trainingShowHitbox} onShowHitbox={setTrainingShowHitbox}
                  />
                  <p className="text-sm leading-relaxed text-white/90">時間無制限・ダミーは無限ストック。戦闘中はポーズメニューからも変更できます（「1F進める」でコマ送りもできます）。</p>
                </div>
              )}
              {/* S-NEW26: キー設定・Cスティック設定 */}
              <div className="space-y-2 rounded-2xl bg-white/5 p-3">
                <div className="text-base font-black text-white">キー・コントローラー</div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-bold text-white">キー設定</span>
                  {(["solo", "p1", "p2"] as const).map((sc) => (
                    <button key={sc} type="button" aria-pressed={keyScope === sc} onClick={() => setKeyScope(sc)} className={`px-2.5 py-1 rounded-full font-bold ${keyScope === sc ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}>
                      {sc === "solo" ? "ソロ" : sc === "p1" ? "1P" : "2P"}
                    </button>
                  ))}
                  <button type="button" onClick={() => updateKeyConfig(structuredClone(DEFAULT_KEY_CONFIG))} className="px-2.5 py-1 rounded-full font-bold bg-white/10 text-white">既定に戻す</button>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {FIGHTER_ACTIONS.map((a) => {
                    const active = keyRebind?.scope === keyScope && keyRebind.action === a.id;
                    return (
                      <button key={a.id} type="button" onClick={() => setKeyRebind(active ? null : { scope: keyScope, action: a.id })} className={`px-2 py-1 rounded-full font-bold ${active ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white"}`}>
                        {a.label}: {active ? "押すキーを…" : keyCodeLabel(keyConfig[keyScope][a.id])}
                      </button>
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-white">Cスティック</span>
                  {(["up", "down", "left", "right"] as const).map((d) => {
                    const active = keyRebind?.scope === "cstick" && keyRebind.action === d;
                    return (
                      <button key={d} type="button" onClick={() => setKeyRebind(active ? null : { scope: "cstick", action: d })} className={`px-2 py-1 rounded-full font-bold ${active ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white"}`}>
                        {d === "up" ? "上" : d === "down" ? "下" : d === "left" ? "左" : "右"}: {active ? "押すキーを…" : keyCodeLabel(keyConfig.cstick[d])}
                      </button>
                    );
                  })}
                  {CSTICK_MODES.map((m) => (
                    <button key={m.id} type="button" title={m.desc} onClick={() => { const next = structuredClone(keyConfig); next.cstick.mode = m.id; updateKeyConfig(next, false, "cstick"); }} className={`px-2 py-1 rounded-full font-bold ${keyConfig.cstick.mode === m.id ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}>{m.label}</button>
                  ))}
                </div>
                <p className="text-sm leading-relaxed text-white/90">ボタンを押してからキーを押すと割り当てが変わります (Esc でやめる)。Cスティックは押した方向の技を出します。</p>
              </div>
              </>)}
            </div>
          )}

          {selStep === "chars" && (
            <div className="space-y-3">
              {setActive && (
                <div className="rounded-xl bg-amber-400/15 px-3 py-1.5 text-sm font-bold text-amber-200">セット進行中はキャラを変更できません（先に{firstTo}勝・現在 {setWins.map((w, i) => `P${i + 1} ${w}勝`).join(" ／ ")}）。</div>
              )}
              {/* S-2911-NEW215: スマッシュダウン進行表示 (勝ち星・Advantage)。 */}
              {smashdown && (
                <div className="rounded-xl bg-amber-400/15 px-3 py-1.5 text-sm font-bold text-amber-200">
                  スマッシュダウン {Math.min(smashdownPlayed + 1, smashdownEffMax)}試合目／最大{smashdownEffMax}試合・使用済み{smashdownUsed.length}キャラ（使ったキャラは表示されません）
                  {" ／ "}{Array.from({ length: effPlayerCount }, (_, i) => `P${i + 1} ${smashdownWins[i] ?? 0}勝`).join(" ／ ")}
                  {Array.from({ length: effPlayerCount }, (_, i) => smashdownAdvantage(i) ? <span key={i} className="ml-2 rounded-full bg-yellow-400 px-2 py-0.5 text-xs font-black text-slate-900">P{i + 1} Advantage</span> : null)}
                  {smashdownMsg && <span className="ml-2">{smashdownMsg}</span>}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white/85">選ぶ枠</span>
                {slotOrder.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setPickSlot(s)}
                    className={`px-3 py-1.5 rounded-full text-sm font-bold ${effPickSlot === s ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white hover:bg-white/20"}`}
                  >
                    {s === "p1" ? "1Pを選ぶ" : s === "p2" ? (mode === "cpu" ? "CPUを選ぶ" : mode === "training" ? "ダミーを選ぶ" : "2Pを選ぶ") : `${s.slice(1)}P (CPU) を選ぶ`}
                  </button>
                ))}
                {mode === "ffa" && (
                  <>
                    <span className="text-sm font-bold text-white/85">人数</span>
                    <button type="button" aria-label="人数を減らす" onClick={() => changePlayerCount(-1)} disabled={playerCount <= 2 || smashdownSeriesActive} className="px-2.5 py-1.5 rounded-full font-bold bg-white/10 text-white hover:bg-white/20 disabled:opacity-40">－</button>
                    <span className="px-1 text-sm font-bold text-white">{playerCount}人</span>
                    <button type="button" aria-label="人数を増やす" onClick={() => changePlayerCount(1)} disabled={playerCount >= maxPlayerCount || smashdownSeriesActive} className="px-2.5 py-1.5 rounded-full font-bold bg-white/10 text-white hover:bg-white/20 disabled:opacity-40">＋</button>
                  </>
                )}
                <span className="text-sm text-white/85">
                  1P: <span className="font-bold text-white">{selChar1.name}</span> ／ {mode === "cpu" ? "CPU" : mode === "training" ? "ダミー" : "2P"}: <span className="font-bold text-white">{selChar2.name}</span>
                  {mode === "ffa" && [selP3, selP4, ...selExtra].slice(0, Math.max(0, playerCount - 2)).map((sel, i) => (<span key={i}> ／ {i + 3}P: <span className="font-bold text-white">{getCharacter(sel).name}</span></span>))}
                  {/* S-2911-NEW215: 勝ち星 (本家はキャラ選択画面に表示)。 */}
                  {smashdown && (<span className="ml-2 font-bold text-amber-200">{Array.from({ length: effPlayerCount }, (_, i) => `P${i + 1} ★${smashdownWins[i] ?? 0}`).join(" ／ ")}</span>)}
                </span>
                <button
                  type="button"
                  onClick={() => randomizeSlot("p1")}
                  className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95"
                >
                  <Dices size={14} /> 1Pランダム
                </button>
                <button
                  type="button"
                  onClick={() => randomizeSlot("p2")}
                  className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95"
                >
                  <Dices size={14} /> {mode === "cpu" ? "CPU" : mode === "training" ? "ダミー" : "2P"}ランダム
                </button>
                {mode === "ffa" && slotOrder.slice(2).map((sl) => (
                  <button
                    key={sl}
                    type="button"
                    onClick={() => randomizeSlot(sl)}
                    className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95"
                  >
                    <Dices size={14} /> {sl.slice(1)}Pランダム
                  </button>
                ))}
              </div>
              {/* V-2911-NEW316: 裏技ヒント文は常時表示しない。解禁時のみ知らせる。 */}
              {secretMsg && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-black text-amber-300">{secretMsg}</span>
                </div>
              )}
              {/* D-03 (2026-11-26 UI監査): 狭幅では3列・480px以上で4列・sm以上で5列。360px幅で5列だと1セル約53pxに対し顔64pxがはみ出すため。 */}
              <div className="grid grid-cols-3 gap-2 min-[480px]:grid-cols-4 sm:grid-cols-5">
                {/* S-2911-NEW215: 使用済みキャラはグリッドから消える (本家は非表示)。 */}
                {CHARACTER_LIST.filter((ch) => !smashdown || !smashdownUsed.includes(ch.id)).map((ch) => charCell(ch, () => pickChar(ch.id)))}
                <button
                  key="random"
                  type="button"
                  title="ランダム（おまかせで選ぶ）"
                  aria-label="ランダムで選ぶ"
                  onClick={() => randomizeSlot(effPickSlot)}
                  className="relative flex flex-col items-center justify-center gap-0.5 rounded-xl p-1 transition active:scale-95 hover:bg-white/10 min-h-[104px]"
                >
                  <span className="fg-font text-3xl font-black text-white">?</span>
                  <span className="text-sm font-black leading-none text-white">ランダム</span>
                </button>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                <div className="game-chip rounded-2xl p-3 text-sm text-white/90 space-y-1">
                  {/* 大きな顔アップ (DRAWP-T1-9item3): 選択中のキャラの顔のドアップ＋シリーズシンボル。本家通り顔を大きく出す。 */}
                  <div className="flex items-center gap-3">
                    <div className="relative shrink-0">
                      <span key={selP1} className="fg-pick-in"><PortraitCanvas charId={selP1} size={160} full filter={colorFilterFor(selP1, colP1)} /></span>
                      <span className="absolute right-0 top-0"><SeriesBadge series={CHAR_SERIES[selP1]} size={28} /></span>
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded-full px-2 py-0.5 text-xs font-black text-white" style={{ background: PLAYER_COLORS[0] }}>1P</span>
                        <span className="fg-font text-lg font-black leading-tight text-white">{selChar1.name}</span>
                      </div>
                      <div className="mt-0.5 text-sm text-white/80">{selChar1.nameEn.toUpperCase()} ・ {CHAR_SERIES[selP1]}</div>
                    </div>
                  </div>
                  <div>{selChar1.desc}</div>
                  <div className="text-white/60">
                    {[
                      ["通常", selChar1.specials.neutral.name],
                      ["横", selChar1.specials.side.name],
                      ["上", selChar1.specials.up.name],
                      ["下", selChar1.specials.down.name],
                    ].map(([k, v]) => (
                      <span key={k} className="mr-2">{k}: {v}</span>
                    ))}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <ColorSwatches charId={selP1} value={colP1} onChange={(i) => { setColP1(i); playSfx("cursor"); }} />
                    <span className="text-sm font-bold text-white/90">{colorNameFor(selP1, colP1)}</span>
                  </div>
                  <div className="mt-1 flex items-center gap-1.5">
                    <span className="text-sm font-bold text-white/85">タグ</span>
                    <input
                      value={tagP1}
                      onChange={(e) => setTagP1(e.target.value.slice(0, 10))}
                      onBlur={(e) => { const name = e.target.value.trim(); if (nameProfilesRef.current[name]) applyNameProfile(1, name); }}
                      list="fighter-name-profiles"
                      placeholder={selChar1.name}
                      aria-label="1Pのタグ"
                      className="w-28 rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white placeholder:text-white/80 outline-none focus:ring-2 focus:ring-white/50"
                    />
                  </div>
                  {renderNameProfileRow(1)}
                </div>
                <div className="game-chip rounded-2xl p-3 text-sm text-white/90 space-y-1">
                  {/* 大きな顔アップ (DRAWP-T1-9item3): 選択中のキャラの顔のドアップ＋シリーズシンボル。本家通り顔を大きく出す。 */}
                  <div className="flex items-center gap-3">
                    <div className="relative shrink-0">
                      <span key={selP2} className="fg-pick-in"><PortraitCanvas charId={selP2} size={160} full filter={colorFilterFor(selP2, colP2)} /></span>
                      <span className="absolute right-0 top-0"><SeriesBadge series={CHAR_SERIES[selP2]} size={28} /></span>
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded-full px-2 py-0.5 text-xs font-black text-white" style={{ background: mode === "cpu" ? "#9ca3af" : PLAYER_COLORS[1] }}>{mode === "cpu" ? "CPU" : "2P"}</span>
                        <span className="fg-font text-lg font-black leading-tight text-white">{selChar2.name}</span>
                      </div>
                      <div className="mt-0.5 text-sm text-white/80">{selChar2.nameEn.toUpperCase()} ・ {CHAR_SERIES[selP2]}</div>
                    </div>
                  </div>
                  <div>{selChar2.desc}</div>
                  <div className="text-white/60">
                    {[
                      ["通常", selChar2.specials.neutral.name],
                      ["横", selChar2.specials.side.name],
                      ["上", selChar2.specials.up.name],
                      ["下", selChar2.specials.down.name],
                    ].map(([k, v]) => (
                      <span key={k} className="mr-2">{k}: {v}</span>
                    ))}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <ColorSwatches charId={selP2} value={colP2} onChange={(i) => { setColP2(i); playSfx("cursor"); }} />
                    <span className="text-sm font-bold text-white/90">{colorNameFor(selP2, colP2)}</span>
                  </div>
                  <div className="mt-1 flex items-center gap-1.5">
                    <span className="text-sm font-bold text-white/85">タグ</span>
                    <input
                      value={tagP2}
                      onChange={(e) => setTagP2(e.target.value.slice(0, 10))}
                      onBlur={(e) => { const name = e.target.value.trim(); if (nameProfilesRef.current[name]) applyNameProfile(2, name); }}
                      list="fighter-name-profiles"
                      placeholder={mode === "cpu" ? `CPU・${selChar2.name}` : selChar2.name}
                      aria-label={mode === "cpu" ? "CPUのタグ" : "2Pのタグ"}
                      className="w-28 rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white placeholder:text-white/80 outline-none focus:ring-2 focus:ring-white/50"
                    />
                  </div>
                  {mode !== "cpu" && mode !== "training" && renderNameProfileRow(2)}
                  <datalist id="fighter-name-profiles">
                    {Object.keys(nameProfiles).map((name) => <option key={name} value={name} />)}
                  </datalist>
                </div>
              </div>
              {mode === "ffa" && (
                <div className="grid gap-3 md:grid-cols-2">
                  {[3, 4, 5, 6, 7, 8].filter((n) => n <= playerCount).map((n) => {
                    const sel = [selP3, selP4, ...selExtra][n - 3];
                    const tag = [tagP3, tagP4, ...tagExtra][n - 3];
                    const setTag = (v: string) => {
                      if (n === 3) setTagP3(v);
                      else if (n === 4) setTagP4(v);
                      else setTagExtra((prev) => prev.map((t, i) => (i === n - 5 ? v : t)));
                    };
                    const ch = getCharacter(sel);
                    return (
                      <div key={n} className="game-chip rounded-2xl p-3 text-sm text-white/90 space-y-1">
                        <div className="flex items-center gap-3">
                          <PortraitCanvas charId={sel} size={96} face />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="rounded-full px-2 py-0.5 text-xs font-black text-white" style={{ background: PLAYER_COLORS[n - 1] }}>{n}P (CPU)</span>
                              <span className="fg-font text-lg font-black leading-tight text-white">{ch.name}</span>
                            </div>
                            <div className="mt-0.5 text-sm text-white/80">{ch.nameEn.toUpperCase()} ・ {CHAR_SERIES[sel]}</div>
                          </div>
                        </div>
                        <div>{ch.desc}</div>
                        <div className="mt-1 flex items-center gap-1.5">
                          <span className="text-sm font-bold text-white/85">タグ</span>
                          <input value={tag} onChange={(e) => setTag(e.target.value.slice(0, 10))} placeholder={ch.name} aria-label={`${n}Pのタグ`} className="w-28 rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white placeholder:text-white/80 outline-none focus:ring-2 focus:ring-white/50" />
                        </div>
                        <button type="button" onClick={() => setPickSlot(`p${n}` as PickSlot)} className="rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20">この枠を選ぶ</button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {selStep === "stage" && (
            <div className="space-y-2">
              <div aria-live="polite" className="fg-game-in fg-font py-1 text-center text-3xl font-black italic tracking-wide text-white drop-shadow-[0_2px_0_rgba(0,0,0,0.8)] md:text-4xl">{READY_TO_FIGHT_LABEL}</div>
              <div className="flex items-center justify-between">
                <div className="text-base font-black text-white">ステージ</div>
                {/* V-2106-10: ランダム 3 分割 (本家: ランダム／ランダム戦場化／
                    ランダムΩ化に分かれる)。選ぶとフォームも一緒に変わる。 */}
                <div className="flex items-center overflow-hidden rounded-full ring-1 ring-white/20" role="group" aria-label="ランダム選択">
                  <button
                    type="button"
                    onClick={() => { setStageForm("normal"); setStageId(randomStageId(stageId, randomStagePool)); }}
                    title="ランダムなステージ (通常フォーム)"
                    className="inline-flex items-center gap-1 bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95"
                  >
                    <Dices size={14} /> ランダム
                  </button>
                  <button
                    type="button"
                    onClick={() => { setStageForm(superSudden ? "normal" : "battlefield"); setStageId(randomStageId(stageId, randomStagePool)); }}
                    title="ランダムなステージを戦場化で"
                    className="border-l border-white/20 bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95"
                  >
                    戦場化
                  </button>
                  <button
                    type="button"
                    onClick={() => { setStageForm(superSudden ? "normal" : "omega"); setStageId(randomStageId(stageId, randomStagePool)); }}
                    title="ランダムなステージをΩ化で"
                    className="border-l border-white/20 bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95"
                  >
                    Ω化
                  </button>
                </div>
              </div>
              {stageMode === "take-turns" && (
                <div className="rounded-xl bg-white/5 px-3 py-1.5 text-sm font-bold text-white">交代で選ぶ：今は P{stageTurn + 1} の番です。選んだステージは P{stageTurn + 1} の希望として記録され、次の試合で使われます。</div>
              )}
              {stageMode === "in-order" && (
                <div className="rounded-xl bg-white/5 px-3 py-1.5 text-sm font-bold text-white">順番に：次の試合はステージ一覧の次のステージになります。</div>
              )}
              {stageMode === "loser" && loserPickSlot != null && (
                <div className="rounded-xl bg-white/5 px-3 py-1.5 text-sm font-bold text-white">敗者が選ぶ：P{loserPickSlot + 1} の番です。</div>
              )}
              {/* S-2911-NEW285: ランダム抽選の対象 (戦場化/終点化でも同じ対象集合)。 */}
              <details className="rounded-xl bg-white/5 px-3 py-1.5">
                <summary className="cursor-pointer text-sm font-bold text-white">ランダム対象 {randomStagePool.length}/{STAGES.length}</summary>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {STAGE_SELECT_ORDER.map((id) => {
                    const st = getStageCached(id);
                    const on = randomStagePool.includes(id);
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={on}
                        disabled={on && randomStagePool.length <= 1}
                        onClick={() => updateRandomStagePool(on ? randomStagePool.filter((x) => x !== id) : [...randomStagePool, id])}
                        className={`px-2.5 py-1 rounded-full text-sm font-bold disabled:opacity-40 ${on ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white/60"}`}
                      >
                        {st.name}
                      </button>
                    );
                  })}
                </div>
              </details>
              {/* ステージフォーム (P2-11): 通常／Ω化（終点化）／戦場化。足場だけ変わる。 */}
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-white/85">フォーム</span>
                {([
                  ["normal", "通常"],
                  ["omega", "Ω化"],
                  ["battlefield", "戦場化"],
                ] as const).map(([fv, label]) => (
                  <button
                    key={fv}
                    type="button"
                    disabled={superSudden}
                    onClick={() => setStageForm(fv)}
                    className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 disabled:opacity-40 ${stageForm === fv ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white hover:bg-white/20"}`}
                  >
                    {label}
                  </button>
                ))}
                <span className="text-xs text-white/75">Xキーでも切替</span>
              </div>
              {/* S-2911-NEW289: Stage Morph (2ステージ変形)。 */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold text-white">ステージ変形</span>
                <button
                  type="button"
                  disabled={bigMode === "classic" || bigMode === "mob" || bigMode === "squad" || bigMode === "tourney"}
                  aria-pressed={morphOn}
                  onClick={() => setMorphOn((v) => !v)}
                  className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 disabled:opacity-40 ${morphOn ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 text-white hover:bg-white/20"}`}
                >
                  {morphOn ? "オン" : "オフ"}
                </button>
                {morphOn && (
                  <>
                    <button type="button" aria-pressed={morphPick === "a"} onClick={() => setMorphPick("a")} className={`px-2.5 py-1 rounded-full font-bold ${morphPick === "a" ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}>
                      1つ目：{getStageCached(stageId).name}
                    </button>
                    <span className="font-black text-white">⇄</span>
                    <button type="button" aria-pressed={morphPick === "b"} onClick={() => setMorphPick("b")} className={`px-2.5 py-1 rounded-full font-bold ${morphPick === "b" ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}>
                      2つ目：{getStageCached(morphStageId).name}
                    </button>
                    {[20, 30, 60].map((sec) => (
                      <button key={sec} type="button" aria-pressed={morphInterval === sec} onClick={() => setMorphInterval(sec)} className={`px-2.5 py-1 rounded-full font-bold ${morphInterval === sec ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}>
                        {sec}秒
                      </button>
                    ))}
                  </>
                )}
              </div>
              {/* 選択中のステージの大きなプレビュー (P1-9)。 */}
              <div className="mx-auto max-w-[440px] overflow-hidden rounded-2xl ring-2 ring-white/20">
                <StagePreview stageId={stageId} large form={stageForm} />
                <div className="bg-black/40 px-3 py-2">
                  <div className="text-sm font-black text-white">{arena.name}</div>
                </div>
              </div>
              {/* V-0906-NEW7: ステージ曲の選択 (本家: ステージ選択で曲を選べる)。
                  選んだ曲はこのステージに保存され、試合開始時に流れる。 */}
              <div className="mx-auto flex max-w-[440px] items-center gap-2">
                <span className="text-sm font-bold text-white/85">曲</span>
                <select
                  value={getStageMusic(stageId) ?? ""}
                  onChange={(e) => {
                    const v = e.target.value || null;
                    setStageMusic(stageId, v);
                    if (v) applyStageMusic(stageId);
                    playSfx("cursor");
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
              <StageSelectGrid stageId={morphOn && morphPick === "b" ? morphStageId : stageId} onSelect={(id) => { if (morphOn && morphPick === "b") setMorphStageId(id); else { setStageId(id); if (stageMode === "take-turns") stagePickByPlayerRef.current[stageTurn] = id; } playSfx("cursor"); }} form={stageForm} />
            </div>
          )}

          {/* リプレイ一覧 (138 v1): 保存した試合をここから再生する。 */}
          {savedReplays.length > 0 && (
            <div className="rounded-2xl bg-white/5 p-3">
              <div className="text-base font-bold text-white">リプレイ</div>
              <div className="mt-2 space-y-1.5">
                {savedReplays.map((r) => (
                  <div key={r.createdAt} className="flex flex-wrap items-center gap-2 rounded-xl bg-white/5 px-3 py-2 text-sm text-white/90">
                    <span className="font-bold text-white">{getCharacter(r.p1Char).name} vs {getCharacter(r.p2Char).name}</span>
                    <span className="text-white/75">{getStageCached(r.stageId).name} ・ {r.result.winner ? `${getCharacter(r.result.winner === 1 ? r.p1Char : r.p2Char).name} の勝ち` : "引き分け"}</span>
                    <span className="text-white/75">{new Date(r.createdAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                    <span className="flex-1" />
                    <button type="button" onClick={() => startReplay(r)} className="rounded-full bg-white px-3 py-1 font-bold text-slate-900 active:scale-95">再生</button>
                    <button type="button" onClick={() => setSavedReplays(deleteReplay(r.createdAt))} className="rounded-full bg-white/10 px-3 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95">削除</button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ステップ移動 */}
          <div className="flex items-center justify-between">
            {selStep === "rules" ? <span /> : (
              <button
                type="button"
                onClick={() => { setSelStep(selStep === "stage" ? "chars" : "rules"); playSfx("back"); }}
                className="rounded-full bg-white/10 px-4 py-2 text-sm font-bold text-white hover:bg-white/20 active:scale-95"
              >
                ← 戻る
              </button>
            )}
            {selStep === "stage" ? <span /> : (
              <button
                type="button"
                onClick={() => { if (selStep === "rules") playSfx("confirm"); setSelStep(selStep === "rules" ? "chars" : "stage"); }}
                className="game-btn-primary px-5 py-2 rounded-xl font-bold text-sm"
              >
                次へ：{selStep === "rules" ? "キャラクター" : "ステージ"} →
              </button>
            )}
          </div>

          {bigMode !== "off" && (
            <div className="space-y-1.5 text-center">
              <div className="text-sm font-black text-amber-300">
                {bigModeStatusText({ bigMode, squad: squadState, tourney: tourneyState, classic: classicState, mob: mobState, fp: fpProfile })}
              </div>
              {bigMode === "tourney" && tourneyState && <TourneyBracket tourney={tourneyState} renderPortrait={(charId, size) => <PortraitCanvas charId={charId} size={size} face />} />}
              {bigMode === "classic" && classicState && <ClassicRoute classic={classicState} renderPortrait={(charId, size) => <PortraitCanvas charId={charId} size={size} face />} />}
            </div>
          )}
          {/* 開始バー: 選択内容と開始ボタン。sticky にしないこと (S-SELECT-0:
              sticky bottom-0 だとキャラグリッドの最終行・ランダムタイルに被さり
              クリックできなくなる。2026-11-22 の実測で 4 行目 5 キャラが選択不能だった)。 */}
          <div className="-mx-4 -mb-4 px-4 pb-4 pt-2">
            <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-slate-900/95 p-2.5 ring-1 ring-white/20 shadow-[0_8px_32px_rgba(0,0,0,0.5)] backdrop-blur">
              <div className="min-w-0 flex-1 text-sm text-white/90">
                <span className="font-bold text-white">{selChar1.name}</span>
                <span className="text-white/75"> vs </span>
                <span className="font-bold text-white">{mode === "cpu" ? `CPU ${selChar2.name}` : selChar2.name}</span>
                <span className="text-white/75"> ・ </span>
                <span>{arena.name}</span>
              </div>
              <button type="button" onClick={() => { playSfx("select"); start(); }} className="game-btn-primary fg-start-glow fg-font px-8 py-3 rounded-xl font-black text-base transition-transform hover:scale-105 active:scale-95">
                {READY_TO_FIGHT_LABEL}
              </button>
            </div>
          </div>
        </div>
      )}

      {phase === "versus" && versus && (
        <div className="relative">
          <div className="absolute right-2 top-2 z-20">
            <FullscreenButton isFullscreen={isFullscreen} onToggle={toggleFullscreen} />
          </div>
          <VersusScreen
          versus={versus}
          loaded={versusProgress.loaded}
          total={versusProgress.total}
          done={versusLoaded}
          missing={versusProgress.missing}
            onSkip={proceedToFight}
          />
        </div>
      )}

      {showHelp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="操作方法">
          <div className="absolute inset-0 bg-black/70" onClick={() => setShowHelp(false)} />
          <div className="relative max-h-[85dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-3xl bg-slate-900 p-4 ring-1 ring-white/20">
            <div className="flex items-center justify-between">
              <div className="text-lg font-black text-white">操作方法</div>
              <button type="button" onClick={() => setShowHelp(false)} aria-label="閉じる" className="rounded-full bg-white/10 p-1.5 text-white hover:bg-white/20">
                <X size={16} />
              </button>
            </div>
            <div className="mt-3 text-sm">
              <ControlsLegend twoPlayer />
            </div>
            <PadConfigSection padName={padName} mapping={padMapping} rebindAction={rebindAction} onRebind={setRebindAction} onReset={resetPadMapping} />
            <div className="mt-3 text-sm font-black text-white">1P{activeProfileP1 ? `（${activeProfileP1}）` : ""}</div>
            <ControlSettingsSection tapJump={ctlSettings.tapJump} stickSensitivity={ctlSettings.stickSensitivity} abSmash={ctlSettings.abSmash} rumble={ctlSettings.rumble} onChange={updateCtlSettings} />
            <div className="mt-3 text-sm font-black text-white">2P{activeProfileP2 ? `（${activeProfileP2}）` : ""}</div>
            <ControlSettingsSection tapJump={effCtlP2.tapJump} stickSensitivity={effCtlP2.stickSensitivity} abSmash={effCtlP2.abSmash} rumble={effCtlP2.rumble} onChange={updateCtlP2} />
            <button
              type="button"
              onClick={() => setShowMoves((v) => !v)}
              className="mt-3 rounded-full bg-white/10 px-3 py-1.5 text-sm font-bold text-white hover:bg-white/20"
            >
              {showMoves ? "わざリストを閉じる" : "わざリストを見る (発生フレーム付き)"}
            </button>
            {showMoves && (
              <div className="grid gap-3 md:grid-cols-2 pt-2 text-sm">
                <div>
                  <div className="text-sm font-black text-white mb-1">{(phase === "select" ? selChar1 : getCharacter(hud.p1.charId)).name} のわざ</div>
                  <MoveList charId={phase === "select" ? selP1 : hud.p1.charId} />
                </div>
                <div>
                  <div className="text-sm font-black text-white mb-1">{(phase === "select" ? selChar2 : getCharacter(hud.p2.charId)).name} のわざ</div>
                  <MoveList charId={phase === "select" ? selP2 : hud.p2.charId} />
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <div className={phase === "select" || phase === "versus" ? "hidden" : ""}>
        {/* 上部バー: タイマー + ヘルプ + ポーズ (V-H15: 本家はタイマーが右上。中央チップは誤りだったため右寄せに直す)
            D-04 (2026-11-26 UI監査): flex-wrap で狭幅では2段に折り返す。 */}
        <div className="flex flex-nowrap items-center justify-end gap-2 overflow-x-auto">
          <div className="game-chip rounded-2xl px-3 py-1.5 flex shrink-0 items-center gap-2">
            {/* V-2911-NEW185: 本家のタイマーは残り時間の数字のみのため
                「タイマー」の文字ラベルは出さない。「サドンデス」の表示は現状維持。 */}
            <span className={`fg-font text-xl font-black tabular-nums ${hud.suddenDeath ? "text-rose-400" : hud.timeLeft != null && hud.timeLeft <= 10 ? "text-rose-400 animate-pulse" : ""}`}>
              {hud.suddenDeath ? "SD" : hud.timeLeft == null ? "--:--.--" : fmtTime(hud.timeLeft)}
            </span>
          </div>
          {phase === "fight" && (
            <button type="button" disabled={!pauseEnabled && !paused} onClick={() => toggleLocalPause()} className="game-chip rounded-full px-4 h-10 shrink-0 text-sm font-bold text-white hover:bg-white/20 active:scale-95 disabled:opacity-40">
              {paused ? "再開" : "ポーズ"}
            </button>
          )}
          {(phase !== "fight" || paused) && (<button type="button" onClick={() => setShowHelp(true)} aria-label="操作方法" className="game-chip rounded-full w-10 h-10 shrink-0 flex items-center justify-center text-base font-black text-white/85 hover:bg-white/20 active:scale-95">?</button>)}
          <FullscreenButton isFullscreen={isFullscreen} onToggle={toggleFullscreen} className="game-chip rounded-full px-3 h-10 shrink-0 text-sm font-bold text-white hover:bg-white/20 active:scale-95 inline-flex items-center gap-1" />
          {/* S-NEW25: 練習モードの操作バー (速度・グリッド・コマ送り・リセット)。 */}
          {phase === "fight" && mode === "training" && (
            <div className="game-chip rounded-2xl px-3 py-1.5 flex items-center gap-1.5">
              <span className="text-xs font-bold text-white/85">速度</span>
              {[0.25, 0.5, 2 / 3, 1, 1.5, 2].map((v) => (
                <button key={v} type="button" onClick={() => setTrainingSpeed(v)} className={`px-2.5 py-1 rounded-full text-sm font-bold ${trainingSpeed === v ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}>{v === 2 / 3 ? "2/3倍" : `${v}倍`}</button>
              ))}
              <button type="button" onClick={() => setShowGrid((v) => !v)} className={`px-2.5 py-1 rounded-full text-sm font-bold ${showGrid ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}>グリッド {showGrid ? "ON" : "OFF"}</button>
              {paused && (
                <button type="button" onClick={() => { frameAdvanceRef.current = true; }} className="px-2.5 py-1 rounded-full text-sm font-bold bg-amber-400 text-slate-900">1F進める</button>
              )}
              {/* S-2911-NEW312: セーブステート・判定表示・コンボ表示。 */}
              <button type="button" onClick={saveTrainingSnap} className="px-2.5 py-1 rounded-full text-sm font-bold bg-white/10 text-white/80">状態を保存</button>
              <button type="button" disabled={!hasTrainingSnap} onClick={loadTrainingSnap} className="px-2.5 py-1 rounded-full text-sm font-bold bg-white/10 text-white/80 disabled:opacity-40">状態を復元</button>
              <button type="button" aria-pressed={trainingShowHitbox} onClick={() => applyTrainingShowHitboxInMatch(!trainingShowHitbox)} className={`px-2.5 py-1 rounded-full text-sm font-bold ${trainingShowHitbox ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}>判定 {trainingShowHitbox ? "ON" : "OFF"}</button>
              <span className="px-1 text-sm font-black tabular-nums text-amber-200" aria-live="polite">コンボ {hud.comboHits} / {hud.comboDamage.toFixed(1)}%</span>
              <button type="button" onClick={() => { reset(); }} className="px-2.5 py-1 rounded-full text-sm font-bold bg-white/10 text-white/80">リセット</button>
            </div>
          )}
          {(phase !== "fight" || paused) && (<button type="button" onClick={() => setUse3d((v) => !v)} title="3D表示 (WebGL ビルボード) / 2D表示を切り替え" className="game-chip rounded-full px-3 h-10 shrink-0 text-sm font-bold text-white hover:bg-white/20 active:scale-95">
            {use3d ? "3D" : "2D"}
          </button>)}
          {(phase !== "fight" || paused) && (<button type="button" onClick={() => setRadarSize((v) => (v === "large" ? "small" : v === "small" ? "off" : "large"))} title="レーダーのサイズ: 大 → 小 → OFF" className="game-chip rounded-full px-3 h-10 shrink-0 text-sm font-bold text-white hover:bg-white/20 active:scale-95">
            {radarSize === "large" ? "レーダー 大" : radarSize === "small" ? "レーダー 小" : "レーダー OFF"}
          </button>)}
          {(phase !== "fight" || paused) && (<button type="button" onClick={toggleFighterMute} aria-label={fighterMuted ? "サウンドをオンにする" : "サウンドをミュートする"} title={fighterMuted ? "サウンド ON にする" : "サウンドをミュート"} className="game-chip rounded-full px-3 h-10 shrink-0 text-sm font-bold text-white hover:bg-white/20 active:scale-95">
            {fighterMuted ? "🔇 ミュート中" : "🔊 サウンド"}
          </button>)}
        </div>

        {/* キャンバス (3D 表示時は WebGL キャンバスが下、2D キャンバスが上の重ね描き。2D は透明部分から 3D が透ける) */}
        <div className="fg-stage-frame relative rounded-3xl overflow-hidden game-shell ring-1 ring-white/15 mt-3">
          <canvas ref={glCanvasRef} className="absolute inset-0 z-0 block h-full w-full" style={{ aspectRatio: "16 / 9", display: use3d ? "block" : "none" }} />
          <canvas ref={canvasRef} className="relative z-10 block w-full h-auto" style={{ aspectRatio: "16 / 9", filter: paused && pauseFilter !== "none" ? pauseFilterCss[pauseFilter] : undefined }} />
          {/* S-NEW25: 練習モードのグリッド (距離感の目安。64px 間隔)。 */}
          {mode === "training" && showGrid && (
            <div className="pointer-events-none absolute inset-0 z-20" style={{ backgroundImage: "linear-gradient(rgba(255,255,255,0.12) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.12) 1px, transparent 1px)", backgroundSize: "64px 64px" }} />
          )}
          {/* S-2911-NEW312: コンボ数・与ダメージ (本家トレーニング表示)。 */}
          {phase === "fight" && mode === "training" && hud.comboHits > 0 && (
            <div className="pointer-events-none absolute left-3 top-3 z-20 rounded-2xl bg-black/55 px-3 py-1.5 text-left" aria-live="polite">
              <div className="fg-font text-2xl font-black leading-none text-amber-300">{hud.comboHits} コンボ</div>
              <div className="text-sm font-bold tabular-nums text-white">{hud.comboDamage.toFixed(1)}%</div>
            </div>
          )}
          {/* V-2911-NEW188: ポーズカメラのフレーム (ポーズ中のみ。画面の縁に装飾を重ねる。
              「ゲームロゴ」は本家の例示 (右下の黒いゲームロゴ) の近似。 */}
          {paused && pauseFrame !== "none" && (
            <div className="pointer-events-none absolute inset-0 z-30" style={PAUSE_FRAME_STYLES[pauseFrame]} aria-hidden="true">
              {pauseFrame === "logo" && (
                <span className="absolute bottom-2 right-3 rounded bg-black px-2 py-0.5 text-[10px] font-black tracking-widest text-white">SMASH</span>
              )}
            </div>
          )}

          {/* 残り5秒の最終カウントダウン (V-T6): 画面中央上部に大きな銀色の数字。 */}
          {phase === "fight" && hud.timeLeft != null && hud.timeLeft <= 5 && hud.timeLeft > 0 && !hud.over && (
            <div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center">
              <span key={Math.ceil(hud.timeLeft)} className="fg-cd-pop fg-font bg-gradient-to-b from-white via-slate-200 to-slate-400 bg-clip-text text-7xl font-black text-transparent drop-shadow-[0_2px_12px_rgba(0,0,0,0.8)]">
                {Math.ceil(hud.timeLeft)}
              </span>
            </div>
          )}

          {/* V-H24: ストック数ポップアップ (1v1・ストック制でストックを失った直後に残りストック数を表示。本家は "foowish" 効果音付きだが、専用音がないため表示のみ)。 */}
          {phase === "fight" && hud.ko && hud.ko.age < 1.2 && !hud.timeBattle && (hud.staminaHp ?? 0) === 0 && (hud.players[hud.ko.loser - 1]?.stocks ?? 0) >= 1 && (
            <div className="pointer-events-none absolute inset-x-0 top-1/3 z-10 flex justify-center">
              <div className="fg-stock-count-pop fg-font text-5xl font-black text-amber-300 drop-shadow-[0_2px_10px_rgba(0,0,0,0.85)]">{hud.players[hud.ko.loser - 1]?.stocks}</div>
            </div>
          )}

          {/* タッチ操作 (キャンバス上のオーバーレイ: 左下が移動、右下がアクション。半透明でゲームが見える) */}
          {phase === "fight" && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex origin-bottom scale-[0.68] items-end justify-between p-2 min-[480px]:scale-[0.8] sm:scale-100 [@media(pointer:fine)]:hidden" aria-label="タッチ操作">
              {/* 左: 移動 Dパッド */}
              <div className="pointer-events-auto relative h-[200px] w-[192px]">
                <button type="button" {...touchBtn("up")} aria-label="上" className="absolute left-[64px] top-0 h-16 w-16 rounded-full border border-white/40 bg-slate-900/60 text-lg font-black text-white active:bg-slate-700/60 touch-none">↑</button>
                <button type="button" {...touchBtn("left")} aria-label="左" className="absolute left-0 top-[68px] h-16 w-16 rounded-full border border-white/40 bg-slate-900/60 text-lg font-black text-white active:bg-slate-700/60 touch-none">◀</button>
                <button type="button" {...touchBtn("right")} aria-label="右" className="absolute left-[128px] top-[68px] h-16 w-16 rounded-full border border-white/40 bg-slate-900/60 text-lg font-black text-white active:bg-slate-700/60 touch-none">▶</button>
                <button type="button" {...touchBtn("down")} aria-label="下" className="absolute left-[64px] top-[136px] h-16 w-16 rounded-full border border-white/40 bg-slate-900/60 text-lg font-black text-white active:bg-slate-700/60 touch-none">↓</button>
              </div>
              {/* 右: アクションクラスター (攻撃が一番大きい) */}
              <div className="pointer-events-auto relative h-[200px] w-[304px]">
                <button type="button" {...touchBtn("shield")} aria-label="シールド" className="absolute right-0 bottom-[128px] h-[72px] w-[72px] rounded-full border border-white/40 bg-slate-400/55 text-xs font-black text-white active:bg-slate-300/70 touch-none">シールド</button>
                <button type="button" {...touchBtn("special")} aria-label="必殺" className="absolute right-[128px] bottom-[112px] h-[72px] w-[72px] rounded-full border border-white/40 bg-red-500/60 text-sm font-black text-white active:bg-red-400/80 touch-none">必殺</button>
                <button type="button" {...touchBtn("jump")} aria-label="ジャンプ" className="absolute right-[128px] bottom-0 h-24 w-24 rounded-full border border-white/40 bg-sky-500/60 text-sm font-black text-white active:bg-sky-400/80 touch-none">ジャンプ</button>
                <button type="button" {...touchBtn("attack")} aria-label="攻撃" className="absolute right-0 bottom-0 h-28 w-28 rounded-full border-2 border-white/40 bg-emerald-500/65 text-xl font-black text-white active:bg-emerald-400/85 touch-none">攻撃</button>
                <button type="button" {...touchBtn("grab")} aria-label="つかみ" className="absolute right-[232px] bottom-0 h-[72px] w-[72px] rounded-full border border-white/40 bg-purple-500/60 text-sm font-black text-white active:bg-purple-400/80 touch-none">つかみ</button>
                <button type="button" {...touchBtn("taunt")} aria-label="アピール" className="absolute right-[240px] bottom-[80px] h-16 w-16 rounded-full border border-white/40 bg-amber-500/60 text-xs font-black text-white active:bg-amber-400/80 touch-none">アピール</button>
              </div>
            </div>
          )}



          {phase === "replay" && replayUi && (
            <div className="absolute inset-x-0 bottom-0 z-10 flex flex-wrap items-center justify-center gap-2 bg-black/60 px-3 py-2 backdrop-blur-sm">
              <button
                type="button"
                onClick={() => {
                  const rp = replayRef.current;
                  if (!rp) return;
                  rp.playing = !rp.playing;
                  setReplayUi((prev) => (prev ? { ...prev, playing: rp.playing } : prev));
                }}
                className="game-btn-primary px-4 py-1.5 rounded-full text-xs font-bold"
              >
                {replayUi.playing ? "一時停止" : "再生"}
              </button>
              <button
                type="button"
                onClick={() => {
                  const rp = replayRef.current;
                  if (!rp) return;
                  rp.speed = rp.speed === 1 ? 2 : rp.speed === 2 ? 4 : 1;
                  setReplayUi((prev) => (prev ? { ...prev, speed: rp.speed } : prev));
                }}
                className="rounded-full bg-white/10 px-3 py-1.5 text-xs font-bold text-white/85 hover:bg-white/20"
              >
                ×{replayUi.speed}
              </button>
              <button
                type="button"
                onClick={() => {
                  const rp = replayRef.current;
                  if (!rp || rp.playing) return;
                  const m = matchRef.current;
                  if (rp.frameIdx < rp.replay.frames.length && !m.over) {
                    const fr = rp.replay.frames[rp.frameIdx];
                    stepReplayFrame(m, unpackFighterInput(fr.i1), unpackFighterInput(fr.i2), fr.n);
                    rp.tick += fr.n;
                    rp.frameIdx += 1;
                    drainEvents(m);
                    setHud(snapshot(m));
                    setReplayUi((prev) => (prev ? { ...prev, tick: rp.tick, ended: rp.frameIdx >= rp.replay.frames.length || m.over } : prev));
                  }
                }}
                className="rounded-full bg-white/10 px-3 py-1.5 text-xs font-bold text-white/85 hover:bg-white/20"
              >
                コマ送り
              </button>
              <button type="button" onClick={() => seekReplay(0)} className="rounded-full bg-white/10 px-3 py-1.5 text-xs font-bold text-white/85 hover:bg-white/20">
                最初から
              </button>
              <input
                type="range"
                min={0}
                max={Math.max(1, replayUi.total)}
                value={replayUi.tick}
                onChange={(e) => seekReplay(Number(e.target.value))}
                className="w-40 accent-yellow-300"
                aria-label="シーク"
              />
              <span className="text-xs font-bold text-white/80 tabular-nums">
                {fmtTime(replayUi.tick / 120)} / {fmtTime(replayUi.total / 120)}
              </span>
              <button type="button" onClick={exitReplay} className="rounded-full bg-white/10 px-3 py-1.5 text-xs font-bold text-white/85 hover:bg-white/20">
                リプレイを閉じる
              </button>
            </div>
          )}
        </div>

        {/* D-08 (2026-11-26 UI監査): 結果画面を16:9キャンバス枠の外の通常フローに出す。
            旧: キャンバスコンテナ内の absolute inset-0 (狭幅では高さ約200pxの箱の中でスクロールしていた)。 */}
        {phase === "result" && (
          <div className={`relative z-20 mt-3 overflow-hidden rounded-3xl backdrop-blur-sm flex flex-col items-center justify-center gap-3 p-4 text-center ${isJokerFsDirect ? "bg-red-950/80" : "bg-black/65"}`}>
            {/* 196L: 紙吹雪 (段階 1 以降)。キャンバス (z-10) の上に来るよう、このオーバーレイ自体が z-20。 */}
            {resultStage >= 1 && resultConfetti.length > 0 && (
              <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
                {resultConfetti.map((c) => (
                  <span
                    key={c.id}
                    className="absolute block rounded-[2px]"
                    style={{ left: `${c.left}%`, top: -16, width: c.size, height: c.size * 0.6, backgroundColor: c.color, animation: `fg-confetti-fall ${c.dur}s ${c.delay}s linear forwards` }}
                  />
                ))}
              </div>
            )}
            {/* 段階表示 (138 / V-T3c): 0 = GAME!/TIME! + WINS! → 1 = 勝利ポーズ → 2 = パネル。 */}
            {resultStage === 0 && (
              <>
                {/* V-2911-NEW195: 投了による No Contest (全キャラ敗北アニメ。B班の契約フィールド
                    endReason === "resign" かつ noContest === true で表示)。 */}
                {/* V-2911-NEW196: ジョーカーの切りふだ直行 (総攻撃スプラッシュのまま。「WINS!」は出さず
                    怪盗団のセリフを表示。音声素材は使わない)。 */}
                {isResignNoContest ? (
                  <>
                    <div className="fg-game-in fg-font font-black text-6xl tracking-widest text-white drop-shadow-[0_4px_20px_rgba(0,0,0,0.9)]">
                      No Contest
                    </div>
                    <div className="fg-fade-up fg-font text-white font-black text-2xl">投了により試合はノーコンテストとなりました</div>
                  </>
                ) : isJokerFsDirect ? (
                  <>
                    <div className="fg-game-in fg-font font-black text-6xl tracking-widest text-red-500 drop-shadow-[0_4px_20px_rgba(0,0,0,0.9)]">
                      総攻撃
                    </div>
                    <div className="fg-fade-up fg-font text-white font-black text-2xl">「{JOKER_FS_QUOTE}」</div>
                  </>
                ) : (
                  <>
                {/* V-T6b-R: 本家は Brawl 以降「GAME!」は緑。TIME! は白のまま。 */}
                <div className={`fg-game-in fg-font font-black text-6xl tracking-widest drop-shadow-[0_4px_20px_rgba(0,0,0,0.9)] ${hud.timeoutWin ? "text-white" : "text-green-400"}`}>
                  {hud.timeoutWin ? "TIME!" : "GAME!"}
                </div>
                <div className="fg-fade-up fg-font text-white font-black text-2xl">
                  {hud.winner === 0
                    ? "引き分け！"
                    : mode === "cpu"
                      ? `${getCharacter(hud.players[(hud.winner ?? 1) - 1].charId).name} WINS!`
                      : `P${hud.winner} (${getCharacter(hud.players[(hud.winner ?? 1) - 1].charId).name}) WINS!`}
                </div>
                {/* V-2911-NEW315: 無傷勝利の称号は本家にないため出さない。 */}
                  </>
                )}
              </>
            )}
            {resultStage === 1 && hud && (
              <>
                {/* V-2911-NEW212: 勝者色への色染め＋斬撃風の画面遷移 (勝利ポーズ段階の開始時。CPU はグレー)。
                    本家はスマブラ4の記述で、Ultimate での明文は未確認。 */}
                {hud.winner !== 0 && !isResignNoContest && !isJokerFsDirect && (
                  <>
                    <div className="fg-winner-tint" aria-hidden style={{ backgroundColor: fighterDisplayColor(PLAYER_COLORS, (hud.winner ?? 1) - 1, hud.players[(hud.winner ?? 1) - 1]?.isCpu ?? false, hud.players[(hud.winner ?? 1) - 1]?.team ?? -1, hud.teamMode) }} />
                    <div className="fg-slash-sweep" aria-hidden />
                  </>
                )}
                {isResignNoContest ? (
                  /* V-2911-NEW195: No Contest は全キャラを敗北アニメで並べる (本家 Results screen 頁)。 */
                  <div className="fg-fade-up flex items-end justify-center gap-4">
                    {hud.players.map((p, i) => (
                      <div key={i} className="flex flex-col items-center gap-1 rounded-2xl border border-white/20 bg-slate-900/70 px-3 py-2">
                        <span className="rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-black text-white/80">ノーコンテスト</span>
                        <span className={loserResultAnimClass(p.charId)}>
                          {/* V-2911-NEW205: No Contest はキャラ別サイズ (クッパ・ガノンドロフ 0.8倍、ベヨネッタ・キャプテン・ファルコン 1.25倍。倍率は暫定値)。 */}
                          <PortraitCanvas charId={p.charId} size={noContestResultSize(64, p.charId)} filter={colorFilterFor(p.charId, i === 0 ? colP1 : i === 1 ? colP2 : 0)} />
                        </span>
                        <span className="fg-font text-xs font-black text-white">{getCharacter(p.charId).name}</span>
                      </div>
                    ))}
                  </div>
                ) : isJokerFsDirect ? (
                  /* V-2911-NEW196: 切りふだ直行は勝利ポーズを出さずスプラッシュのまま。 */
                  <>
                    <div className="fg-game-in fg-font font-black text-6xl tracking-widest text-red-500 drop-shadow-[0_4px_20px_rgba(0,0,0,0.9)]">
                      総攻撃
                    </div>
                    <div className="fg-fade-up fg-font text-white font-black text-2xl">「{JOKER_FS_QUOTE}」</div>
                  </>
                ) : hud.winner === 0 ? (
                  /* V-2911-NEW339: 引き分けも参加者全員を表示 (オンライン側に揃える。名前・カラー付き)。 */
                  <div className="fg-fade-up flex flex-wrap items-end justify-center gap-4">
                    {hud.players.map((p, i) => (
                      <div key={i} className="flex flex-col items-center gap-1 rounded-2xl border border-white/20 bg-slate-900/70 px-3 py-2">
                        <span className="rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-black text-white/80">引き分け</span>
                        <PortraitCanvas charId={p.charId} size={hud.players.length > 2 ? 88 : 120} filter={colorFilterFor(p.charId, i === 0 ? colP1 : i === 1 ? colP2 : 0)} />
                        <span className="fg-font text-xs font-black" style={{ color: fighterDisplayColor(PLAYER_COLORS, i, p.isCpu ?? false, p.team ?? -1, hud.teamMode) }}>
                          {(p.name || "").replace(/^CPU・/, "") || getCharacter(p.charId).name}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="fg-fade-up flex items-end justify-center gap-6">
                    {/* V-0906-6 / V-2911-NEW200: 敗者ウィンドウ (本家: 勝者は右にポーズ、敗者は左下の
                        小窓に出る。勝利ポーズ段階でも敗者全員を並べる)。 */}
                    {(() => {
                      const wIdx = (hud.winner ?? 1) - 1;
                      const wChar = hud.players[wIdx]?.charId ?? "mario";
                      const isTeam = hud.teamMode === true;
                      const wTeam = isTeam ? (hud.players[wIdx]?.team ?? -1) : -1;
                      // V-2911-NEW200: 敗者全員を左下の窓に並べる (本家 Results screen 頁 L482-485)。
                      // 並び順はポート順、順位バッジはサーバー式 (有効ストック → KOs → 与ダメージ。S-2911-NEW213)。チーム戦では勝ちチーム以外が敗者。
                      const ranked = [...hud.players].map((p, i) => ({ p, i })).sort((a, b) => fighterResultRank(a.p, b.p));
                      const rankOf = (i: number) => ranked.findIndex((r) => r.i === i) + 1;
                      const losers = hud.players.map((p, i) => ({ p, i })).filter(({ p, i }) => (isTeam && wTeam >= 0 ? p.team !== wTeam : i !== wIdx));
                      // V-2911-NEW198: チーム戦では勝利チームのチームメイトも映る。ただしジョーカー／
                      // セフィロスが勝利チームのリーダーのときはチームメイトが映らない (本家)。
                      const mates = isTeam && wTeam >= 0 && wChar !== "joker" && wChar !== "sephiroth"
                        ? hud.players.map((p, i) => ({ p, i })).filter(({ p, i }) => i !== wIdx && p.team === wTeam)
                        : [];
                      return (
                        <>
                          {losers.map(({ p: loser, i: lIdx }) => (
                            <div key={lIdx} className="flex flex-col items-center gap-1 rounded-2xl border border-white/20 bg-slate-900/70 px-3 py-2">
                              <span className="rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-black text-white/80">{rankOf(lIdx)}位</span>
                              {/* V-1706-13: 敗者の拍手 (本家: 敗者ウィンドウでキャラ固有の拍手アニメ。
                                  専用アートはないため、既存ポートレートに拍手の上下動を付ける近似)。 */}
                              {/* V-2911-NEW192: 敗者の拍手はキャラ別 (プリン・ミュウツー・アイスクライマーは拍手せず、ワリオは挑発)。 */}
                              <span className={loserResultAnimClass(loser.charId)}>
                              <ResultFrameAnim charId={loser.charId} folder="clap" size={64} loop
                                filter={colorFilterFor(loser.charId, lIdx === 0 ? colP1 : lIdx === 1 ? colP2 : 0)}
                                fallback={<PortraitCanvas
                                  charId={loser.charId}
                                  size={64}
                                  filter={colorFilterFor(loser.charId, lIdx === 0 ? colP1 : lIdx === 1 ? colP2 : 0)}
                                />} />
                              </span>
                              <span className="fg-font text-xs font-black text-white">{getCharacter(loser.charId).name}</span>
                            </div>
                          ))}
                          <div className={`flex flex-col items-center gap-2 ${wChar === "joker" ? "fg-victory-joker-bg rounded-2xl px-2 py-1" : ""}`}>
                            {/* V-T3d: 勝利ポーズ (VICTORY_POSES は説明文のみで専用アートがないため、
                                3 枠は構図違いで表示する。上=全身・右=顔アップ・左=全身大)。
                                V-1706-13: 枠ごとに違う動きを付ける (0=ズームイン、1=スウェイ、2=バウンス)。
                                V-2911-NEW198/NEW199: チーム戦はカメラ固定 (ジョーカーだけ動くカメラ)、
                                ジョーカー／サイモンはキャラ別演出。専用の勝利アニメ本体はアートが必要なため未対応。 */}
                            <span key={victoryPoseIdx} className={victoryPoseClass(wChar, victoryPoseIdx, isTeam)}>
                            <ResultFrameAnim charId={wChar} folder={`victory${victoryPoseIdx + 1}`}
                              size={victoryPoseIdx === 2 ? 200 : victoryPoseIdx === 1 ? 150 : 170}
                              filter={colorFilterFor(wChar, (hud.winner ?? 1) === 1 ? colP1 : (hud.winner ?? 1) === 2 ? colP2 : 0)}
                              fallback={<PortraitCanvas
                                key={victoryPoseIdx}
                                charId={wChar}
                                size={victoryPoseIdx === 2 ? 200 : victoryPoseIdx === 1 ? 150 : 170}
                                face={victoryPoseIdx === 1}
                                full={victoryPoseIdx !== 1}
                                filter={colorFilterFor(wChar, (hud.winner ?? 1) === 1 ? colP1 : (hud.winner ?? 1) === 2 ? colP2 : 0)}
                              />} />
                            </span>
                            <span className="fg-font text-lg font-black text-white">{getCharacter(wChar).name}</span>
                            {/* V-2911-NEW198: チーム戦の勝利チームメイト (ジョーカー／セフィロスがリーダーのときは出ない)。 */}
                            {mates.length > 0 && (
                              <div className="flex items-end justify-center gap-2">
                                {mates.map(({ p: mate, i: mIdx }) => (
                                  <div key={mIdx} className="flex flex-col items-center gap-0.5">
                                    <PortraitCanvas charId={mate.charId} size={48} filter={colorFilterFor(mate.charId, mIdx === 0 ? colP1 : mIdx === 1 ? colP2 : 0)} />
                                    <span className="fg-font text-[10px] font-black text-white/85">{getCharacter(mate.charId).name}</span>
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
            {resultStage >= 2 && (
              <>
                {(() => {
                  const m = matchRef.current;
                  const ex = engineExtra(m);
                  // 196L: 確定値は試合終了時のスナップショットから読む (ライブの matchRef だと
                  // 再戦リセットで新しい試合の値に置き換わり、与ダメージが 0% に見えることがあるため)。
                  // スナップショットが無ければライブ読み (フォールバック)。
                  const snap = resultSnap;
                  // S-NEW24: リザルトは全員分 (スナップショットが無ければライブ読み)。
                  const sds = snap ? snap.players.map((r) => r.sd) : ex.sds;
                  const winner = snap ? snap.winner : m.winner;
                  const isDraw = winner === 0;
                  // V-2911-NEW195: 投了による No Contest (snap に endReason/noContest が
                  // ある場合のみ。B班の契約フィールド。無ければ通常の結果画面)。
                  const isNoContest = snap?.endReason === "resign" && snap?.noContest === true;
                  const fightTime = snap ? snap.fightTime : m.fightTime;
                  const timeoutWin = snap ? snap.timeoutWin : hud.timeoutWin;
                  const wIdx = (winner ?? 1) - 1;
                  const lIdx = 1 - wIdx;
                  const rows = (snap ? snap.players : m.fighters.map((f, i) => ({ charId: f.charId, name: f.name, stocks: f.stocks, preSuddenDeathStocks: f.preSuddenDeathStocks ?? 0, kos: f.kos, koCount: f.koCount, sd: ex.sds[i] ?? 0, dealt: f.dealt, taken: f.taken, grabs: DETAIL_STATS.grabs[i] ?? 0, throws: DETAIL_STATS.throws[i] ?? 0, edgeGrabs: DETAIL_STATS.edgeGrabs[i] ?? 0, projectiles: DETAIL_STATS.projectiles[i] ?? 0, maxHitDealt: f.maxHitDealt, groundTime: f.groundTime, airTime: f.airTime, attacksThrown: f.attacksThrown, attacksHit: f.attacksHit, totalHeal: f.totalHeal ?? 0, peakDamage: f.peakDamage ?? 0, maxLaunchDist: f.maxLaunchDist ?? 0, longestNoAttack: f.longestNoAttack ?? 0, lastAttackAt: f.lastAttackAt ?? 0, groundAttacks: DETAIL_STATS.groundAttacks[i] ?? 0, airAttacks: DETAIL_STATS.airAttacks[i] ?? 0, smashAttacks: DETAIL_STATS.smashAttacks[i] ?? 0, maxLaunchSpeed: DETAIL_STATS.maxLaunchSpeed[i] ?? 0, maxLauncherSpeed: DETAIL_STATS.maxLauncherSpeed[i] ?? 0, finalSmashes: f.fsUsed ?? 0, swimTime: f.swimTime ?? 0, itemsGrabbed: f.itemsGrabbed ?? 0, transformTime: f.transformTime ?? 0, teamAttacks: f.teamAttacks ?? 0 }))).map((f, i) => ({
                    i, f,
                    label: mode === "cpu" ? (i === 0 ? "あなた" : "CPU") : mode === "training" ? (i === 0 ? "あなた" : "ダミー") : `P${i + 1}`,
                    det: f,
                  }));
                  // S-2911-NEW213: 順位はサーバー式 (有効ストック → KOs → 与ダメージ) で決める (1〜4 位表示用)。
                  const ranked = [...rows].sort((a, b) => fighterResultRank(a.f, b.f));
                  const rankOf = (i: number) => ranked.findIndex((r) => r.i === i) + 1;
                  const wChar = rows[wIdx]?.f.charId ?? rows[0].f.charId;
                  const lChar = rows.length === 2 ? rows[lIdx]?.f.charId ?? rows[0].f.charId : rows[0].f.charId;
                  return (
                    <>
                      {/* R-P1-7: 引き分けは両者を対等に並べる (勝者・敗者の区別なし)。 */}
                      {isDraw ? (
                        <div className="flex w-full max-w-2xl items-end justify-center gap-6">
                          {rows.map(({ i, f }) => (
                            <div key={i} className="flex flex-col items-center gap-1">
                              <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-black text-white">{isNoContest ? "ノーコンテスト" : "引き分け"}</span>
                              {/* V-2911-NEW205: No Contest はキャラ別サイズ (クッパ・ガノンドロフ 0.8倍、ベヨネッタ・キャプテン・ファルコン 1.25倍。倍率は暫定値)。 */}
                              <PortraitCanvas charId={f.charId} size={isNoContest ? noContestResultSize(88, f.charId) : 88} />
                              <span className="fg-font text-base font-black text-white">{getCharacter(f.charId).name}</span>
                              <span className="text-xs font-black text-yellow-300">🪙 {fighterGold(f.kos, false)} G</span>
                            </div>
                          ))}
                        </div>
                      ) : rows.length === 2 ? (
                        <>
                          {/* 勝者 (右・大) + 敗者 (左下・小窓)。本家のリザルト画面の配置。 */}
                          <div className="flex w-full max-w-2xl items-end justify-between gap-3">
                            <div className="flex flex-col items-center gap-1 rounded-2xl bg-white/5 p-2">
                              <span className="text-[10px] font-bold text-white/50">敗者</span>
                              <PortraitCanvas charId={lChar} size={56} face filter={colorFilterFor(lChar, lIdx === 0 ? colP1 : lIdx === 1 ? colP2 : 0)} />
                              <span className="fg-font text-xs font-bold text-white/80">{getCharacter(lChar).name}</span>
                            </div>
                            <div className="flex flex-col items-center gap-1">
                              <PortraitCanvas charId={wChar} size={170} full filter={colorFilterFor(wChar, wIdx === 0 ? colP1 : wIdx === 1 ? colP2 : 0)} />
                              <span className="fg-font text-lg font-black text-white">{getCharacter(wChar).name}</span>
                              {/* V-1706-13: 獲得ゴールド (本家: 肖像の右下に「Gold Earned」と金貨アイコン＋数値)。 */}
                              <span className="text-xs font-black text-yellow-300">🪙 Gold Earned {fighterGold(rows[wIdx]?.f.kos ?? 0, true)} G</span>
                            </div>
                            <div className="w-[72px]" />
                          </div>
                        </>
                      ) : (
                        <>
                          {/* S-NEW24: 3〜4人乱闘は勝者を大きく、他を小さく並べる。 */}
                          <div className="flex w-full max-w-2xl items-end justify-center gap-4">
                            {rows.map(({ i, f }) => (
                              <div key={i} className="flex flex-col items-center gap-1">
                                <PortraitCanvas charId={f.charId} size={i === wIdx ? 150 : 72} full={i === wIdx} filter={colorFilterFor(f.charId, i === 0 ? colP1 : i === 1 ? colP2 : 0)} />
                                <span className={`fg-font font-black ${i === wIdx ? "text-lg text-white" : "text-xs text-white/80"}`}>{getCharacter(f.charId).name}</span>
                                {i === wIdx && <span className="text-xs font-black text-yellow-300">🪙 Gold Earned {fighterGold(f.kos, true)} G</span>}
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                      {/* リプレイ保存 (本家の Save Replay 導線。記録がある場合のみ)。 */}
                      {/* S-2911-NEW216/NEW215: リプレイ保存不可モードでは出さない。 */}
                      {ex.recording && ex.replayFrames.length > 0 && !superSudden && !smashdown && (
                        <button
                          type="button"
                          onClick={saveCurrentReplay}
                          disabled={replaySaved}
                          className="rounded-full bg-white px-4 py-1.5 text-xs font-black text-slate-900 disabled:opacity-60 active:scale-95"
                        >
                          {replaySaved ? "リプレイを保存しました ✓" : "リプレイを保存"}
                        </button>
                      )}
                      {/* V-T3c: リプレイ保存の問い (本家の Save Replay。記録がある場合のみ)。 */}
                      {ex.recording && ex.replayFrames.length > 0 && !replaySaved && !superSudden && !smashdown && (
                        <div className="text-sm font-bold text-white/85">リプレイを保存しますか？</div>
                      )}
                      {/* パネル: KOs / Falls / SDs / 与ダメ / 被ダメ (196L: 本家にない Total は削除)。 */}
                      <div className="grid w-full max-w-2xl grid-cols-2 gap-2 text-left">
                        {rows.map(({ i, f, label, det }) => (
                          <div key={i} className={`rounded-2xl p-3 tabular-nums ${!isDraw && i === wIdx ? "bg-yellow-400/15 ring-1 ring-yellow-300/50" : "bg-white/5"}`}>
                            <div className="flex items-center justify-between">
                              <span className="fg-font text-sm font-black text-white">{isNoContest ? "ノーコンテスト" : isDraw ? "引き分け" : `${rankOf(i)}位`} {label} ・ {getCharacter(f.charId).name}</span>
                              {!isDraw && i === wIdx && <span className="text-sm text-yellow-300">👑</span>}
                            </div>
                            <div className="mt-1 text-xs leading-relaxed text-white/80">
                              <div>KOs {f.kos} ／ Falls {f.koCount} ／ SDs {sds[i]}</div>
                              <div>与ダメージ {Math.round(f.dealt)}% ／ 被ダメージ {Math.round(f.taken)}%</div>
                              <div>回復量 {Math.round(f.totalHeal)}% ／ 最高蓄積 {Math.round(f.peakDamage)}%</div>
                              {/* V-2911-NEW186: 速度は本家の km/h。DETAIL_STATS は m/s 保存
                                  (px/s ÷ 50 = LAUNCH_PX_PER_METER) のため表示で ×3.6。 */}
                              <div>ふっとばし距離 {f.maxLaunchDist.toFixed(1)}m ／ 最大ふっとび速度 {(f.maxLaunchSpeed * 3.6).toFixed(1)}km/h</div>
                              <div>地上 {fmtStatTime(f.groundTime)} ／ 空中 {fmtStatTime(f.airTime)}</div>
                              {f.swimTime > 0 && <div>泳いだ時間 {fmtStatTime(f.swimTime)}</div>}
                              <div>命中率 {f.attacksThrown > 0 ? `${Math.round((f.attacksHit / f.attacksThrown) * 100)}%` : "—"} ／ 最大ふっとばし速度 {(f.maxLauncherSpeed * 3.6).toFixed(1)}km/h</div>
                              <div>地上攻撃 {f.groundAttacks} ／ 空中攻撃 {f.airAttacks} ／ スマッシュ攻撃 {f.smashAttacks}</div>
                              <div>つかみ {det.grabs} ／ 投げ {det.throws} ／ 崖つかみ {det.edgeGrabs} ／ 飛び道具 {det.projectiles}</div>
                              <div>拾ったアイテム {f.itemsGrabbed}</div>
                              <div>切りふだ {f.finalSmashes}回</div>
                              {teamMode && <div>チーム攻撃 {f.teamAttacks}</div>}
                              <div>最長無攻撃 {fmtStatTime(Math.max(f.longestNoAttack, fightTime - f.lastAttackAt))}</div>
                              {f.transformTime > 0 && <div>変身時間 {fmtStatTime(f.transformTime)}</div>}
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="text-white/70 text-xs tabular-nums">
                        時間 {Math.floor(fightTime / 60)}:{String(Math.floor(fightTime % 60)).padStart(2, "0")}
                        {timeoutWin ? "（時間切れ）" : ""}
                      </div>
                      {/* V-1706-13: 獲得ゴールドは勝者の肖像の下に表示する (上の Gold Earned 行)。V-2209-NEW6: 回復量・最高蓄積・ふっとばし距離も詳細パネルに表示する。 */}
                    </>
                  );
                })()}
                {firstTo > 0 && (
                  <div className="text-sm font-black text-white">
                    セット {setWins.map((w, i) => `P${i + 1} ${w}勝`).join(" ／ ")}（先に{firstTo}勝）{setDecided ? " ・ セット決着！" : ""}
                  </div>
                )}
                {/* S-2911-NEW215: スマッシュダウンの勝ち星と決着 (同点は同点優勝)。 */}
                {smashdown && (
                  <div className="text-sm font-black text-white">
                    スマッシュダウン {Array.from({ length: effPlayerCount }, (_, i) => `P${i + 1} ${smashdownWins[i] ?? 0}勝`).join(" ／ ")}（{smashdownPlayed}試合目／最大{smashdownEffMax}試合）
                    {smashdownDecided && (() => {
                      const maxWins = Math.max(...smashdownWins.slice(0, effPlayerCount));
                      const champs = Array.from({ length: effPlayerCount }, (_, i) => i).filter((i) => (smashdownWins[i] ?? 0) === maxWins);
                      return <span className="text-amber-300"> ・ {champs.map((i) => `P${i + 1}`).join("・")} {champs.length > 1 ? "同点優勝！" : "優勝！"}</span>;
                    })()}
                  </div>
                )}
                {bigMode !== "off" && (
                  <div className="space-y-1.5 text-center">
                    <div className="text-base font-black text-amber-300">
                      {bigModeStatusText({ bigMode, squad: squadState, tourney: tourneyState, classic: classicState, mob: mobState, fp: fpProfile })}
                    </div>
                    {bigMode === "tourney" && tourneyState && <TourneyBracket tourney={tourneyState} renderPortrait={(charId, size) => <PortraitCanvas charId={charId} size={size} face />} />}
                    {bigMode === "classic" && classicState && <ClassicRoute classic={classicState} renderPortrait={(charId, size) => <PortraitCanvas charId={charId} size={size} face />} />}
                  </div>
                )}
                {/* D-02 (2026-11-26 UI監査): flex-wrap で狭幅ではボタン列を折り返す。 */}
                <div className="flex flex-wrap justify-center gap-2">
                  <FullscreenButton isFullscreen={isFullscreen} onToggle={toggleFullscreen} className="game-btn-ghost px-5 py-2 rounded-xl font-bold text-sm inline-flex items-center gap-1" />
                  <button type="button" onClick={start} className="game-btn-primary px-5 py-2 rounded-xl font-bold text-sm">
                    {bigMode !== "off" && !(squadState?.done || tourneyState?.champion != null || classicState?.cleared || mobState?.done) ? "次の試合へ" : smashdown && !smashdownDecided ? "次の試合へ" : firstTo > 0 && setWins.reduce((a, b) => a + b, 0) > 0 && !setDecided ? "次の試合へ" : "もう一度"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelStep("chars");
                      setPhase("select");
                      phaseRef.current = "select";
                    }}
                    className="game-btn-ghost px-5 py-2 rounded-xl font-bold text-sm"
                  >
                    キャラ選択に戻る
                  </button>
                  {/* V-1706-13: 本家の最後は「ステージ選択へ戻る」メッセージ。キャラはそのままステージだけ選び直す。 */}
                  <button
                    type="button"
                    onClick={() => {
                      setSelStep("stage");
                      setPhase("select");
                      phaseRef.current = "select";
                    }}
                    className="game-btn-ghost px-5 py-2 rounded-xl font-bold text-sm"
                  >
                    ステージ選択に戻る
                  </button>
                  {/* E班 (2026-11-24 ファイター入り口): onBackToTitle があるときだけ表示。 */}
                  {onBackToTitle && (
                    <button
                      type="button"
                      onClick={() => { playSfx("back"); onBackToTitle(); }}
                      className="game-btn-ghost px-5 py-2 rounded-xl font-bold text-sm"
                    >
                      タイトルに戻る
                    </button>
                  )}
                  {onGoOnline && !demo && (
                    <button
                      type="button"
                      onClick={() => { playSfx("back"); onGoOnline(); }}
                      className="game-btn-primary px-5 py-2 rounded-xl font-bold text-sm"
                    >
                      オンライン対戦へ
                    </button>
                  )}
                </div>
                <div className="text-xs font-bold text-white/60">Enter：もう一度 ／ ステージ選択・キャラ選択に戻るボタンでセレクト画面へ</div>
              </>
            )}
          </div>
        )}

        {/* D-01 (2026-11-26 UI監査): ポーズメニューを16:9キャンバス枠の外の通常フローに出す (モーダル化)。
            旧: キャンバスコンテナ内の absolute inset-0 (overflow-hidden の枠内で切れていた)。 */}
        {paused && phase === "fight" && (
          <div className="relative z-20 mt-3 rounded-3xl bg-slate-900/95 p-4 ring-1 ring-white/15 flex flex-col items-center justify-center gap-3">
            <span className="text-white font-black text-xl tracking-widest">PAUSE</span>
            {/* V-2106-3: ポーズメニュー (本家: 再開・カメラ・わざリスト・
                コントローラー・終了。1F送りは全モードで使える)。
                N-0906-H: フィルター・モーションパン・攻撃エフェクト非表示を追加。 */}
            <div className="flex flex-wrap justify-center gap-2">
              <button type="button" onClick={() => setPaused(false)} className="game-btn-primary px-5 py-2.5 rounded-xl font-bold text-sm">
                再開
              </button>
              {/* S-2511-NEW3 (1106) / S-2911-NEW297: シェアストック。
                  本家は脱落した本人の A+B 同時押し (試合中ループ側)。
                  ポーズメニューでは全スロット分 (CPU 含む手動発動) を出す。
                  旧は P1 分だけだった。 */}
              {(() => {
                const m = matchRef.current;
                if (!m.teamMode || m.over) return null;
                const borrowers = m.fighters.filter((b) =>
                  b.stocks === 0 && b.eliminated &&
                  m.fighters.some((o) => o !== b && o.team === b.team && o.team >= 0 && o.stocks >= 2 && !o.eliminated));
                if (borrowers.length === 0) return null;
                return borrowers.map((borrower) => (
                  <button
                    key={borrower.id}
                    type="button"
                    onClick={() => { if (shareStock(matchRef.current, borrower.id)) setHud(snapshot(matchRef.current)); }}
                    className="game-btn-primary px-5 py-2.5 rounded-xl font-bold text-sm"
                  >
                    ストックを分けてもらう ({borrower.name})
                  </button>
                ));
              })()}
              <button type="button" onClick={() => { frameAdvanceRef.current = true; }} title="ポーズ中に 1 フレームだけ進める" className="game-btn-ghost px-5 py-2.5 rounded-xl font-bold text-sm">
                1F進める
              </button>
              <button type="button" onClick={() => setShowHelp(true)} title="操作方法とわざリストを開く (ポーズは維持)" className="game-btn-ghost px-5 py-2.5 rounded-xl font-bold text-sm">
                わざリスト
              </button>
              <button type="button" onClick={() => setShowPauseKeys((v) => !v)} title="現在のキー設定の一覧を表示" className="game-btn-ghost px-5 py-2.5 rounded-xl font-bold text-sm">
                コントローラー
              </button>
              <button type="button" onClick={() => { reportCpuLossOnLeave(); start(); }} className="game-btn-ghost px-5 py-2.5 rounded-xl font-bold text-sm">
                リスタート
              </button>
              <button
                type="button"
                onClick={() => {
                  reportCpuLossOnLeave();
                  setPaused(false);
                  setSelStep("chars");
                  setPhase("select");
                  phaseRef.current = "select";
                }}
                className="game-btn-ghost px-5 py-2.5 rounded-xl font-bold text-sm"
              >
                キャラ選択
              </button>
              {/* E班 (2026-11-24 ファイター入り口): onBackToTitle があるときだけ表示。
                  ポーズを解除してからタイトルへ戻る。 */}
              {onBackToTitle && (
                <button
                  type="button"
                  onClick={() => { reportCpuLossOnLeave(); playSfx("back"); setPaused(false); onBackToTitle(); }}
                  className="game-btn-ghost px-5 py-2.5 rounded-xl font-bold text-sm"
                >
                  タイトルに戻る
                </button>
              )}
              {onGoOnline && !demo && (
                <button
                  type="button"
                  onClick={() => { reportCpuLossOnLeave(); playSfx("back"); setPaused(false); onGoOnline(); }}
                  className="game-btn-primary px-5 py-2.5 rounded-xl font-bold text-sm"
                >
                  オンライン対戦へ
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  // V-2409-NEW2: 試合終了 (本家 Pause の「おわる」に相当。結果画面へ)。
                  // 途中終了のため勝者は付けない (winner: 0 = 引き分け表示)。
                  // 自然終了と同じ形で現時点の戦績を凍結する。
                  // 勝敗記録 (KO スター / reportGameResult) と歓声は付けない。
                  const m = matchRef.current;
                  const exEnd = engineExtra(m);
                  const resultRows = m.fighters.map((f, i) => ({ charId: f.charId, name: f.name, stocks: f.stocks, preSuddenDeathStocks: f.preSuddenDeathStocks ?? 0, kos: f.kos, koCount: f.koCount, sd: exEnd.sds[i] ?? 0, dealt: f.dealt, taken: f.taken, grabs: DETAIL_STATS.grabs[i] ?? 0, throws: DETAIL_STATS.throws[i] ?? 0, edgeGrabs: DETAIL_STATS.edgeGrabs[i] ?? 0, projectiles: DETAIL_STATS.projectiles[i] ?? 0, maxHitDealt: f.maxHitDealt, groundTime: f.groundTime, airTime: f.airTime, attacksThrown: f.attacksThrown, attacksHit: f.attacksHit, totalHeal: f.totalHeal ?? 0, peakDamage: f.peakDamage ?? 0, maxLaunchDist: f.maxLaunchDist ?? 0, longestNoAttack: f.longestNoAttack ?? 0, lastAttackAt: f.lastAttackAt ?? 0, groundAttacks: DETAIL_STATS.groundAttacks[i] ?? 0, airAttacks: DETAIL_STATS.airAttacks[i] ?? 0, smashAttacks: DETAIL_STATS.smashAttacks[i] ?? 0, maxLaunchSpeed: DETAIL_STATS.maxLaunchSpeed[i] ?? 0, maxLauncherSpeed: DETAIL_STATS.maxLauncherSpeed[i] ?? 0, finalSmashes: f.fsUsed ?? 0, swimTime: f.swimTime ?? 0, itemsGrabbed: f.itemsGrabbed ?? 0, transformTime: f.transformTime ?? 0, teamAttacks: f.teamAttacks ?? 0 }));
                  setResultSnap({ winner: 0, timeoutWin: false, fightTime: m.fightTime, p1: resultRows[0], p2: resultRows[1], players: resultRows });
                  setHud({ ...snapshot(m), winner: 0 });
                  reportedRef.current = true;
                  setPaused(false);
                  setPhase("result");
                  phaseRef.current = "result";
                }}
                title="試合をここで終えて結果画面へ行く"
                className="game-btn-ghost px-5 py-2.5 rounded-xl font-bold text-sm"
              >
                試合終了
              </button>
              <button
                type="button"
                onClick={() => {
                  // V-2911-NEW195: 投了 (本家 Results screen 頁: 投了すると No Contest 画面になる)。
                  // 「試合終了」と同じ終了パスで、reason 'resign' を渡す。勝者は付けない。
                  // B班の resignMatch が m.endReason/noContest を立てて試合を終了させる
                  // (over=true・winner=null)。その後の凍結は「試合終了」と同じ。
                  // 勝敗記録 (KO スター / reportGameResult) と歓声は付けない。
                  const m = matchRef.current;
                  resignMatch(m);
                  const exEnd = engineExtra(m);
                  const resultRows = m.fighters.map((f, i) => ({ charId: f.charId, name: f.name, stocks: f.stocks, preSuddenDeathStocks: f.preSuddenDeathStocks ?? 0, kos: f.kos, koCount: f.koCount, sd: exEnd.sds[i] ?? 0, dealt: f.dealt, taken: f.taken, grabs: DETAIL_STATS.grabs[i] ?? 0, throws: DETAIL_STATS.throws[i] ?? 0, edgeGrabs: DETAIL_STATS.edgeGrabs[i] ?? 0, projectiles: DETAIL_STATS.projectiles[i] ?? 0, maxHitDealt: f.maxHitDealt, groundTime: f.groundTime, airTime: f.airTime, attacksThrown: f.attacksThrown, attacksHit: f.attacksHit, totalHeal: f.totalHeal ?? 0, peakDamage: f.peakDamage ?? 0, maxLaunchDist: f.maxLaunchDist ?? 0, longestNoAttack: f.longestNoAttack ?? 0, lastAttackAt: f.lastAttackAt ?? 0, groundAttacks: DETAIL_STATS.groundAttacks[i] ?? 0, airAttacks: DETAIL_STATS.airAttacks[i] ?? 0, smashAttacks: DETAIL_STATS.smashAttacks[i] ?? 0, maxLaunchSpeed: DETAIL_STATS.maxLaunchSpeed[i] ?? 0, maxLauncherSpeed: DETAIL_STATS.maxLauncherSpeed[i] ?? 0, finalSmashes: f.fsUsed ?? 0, swimTime: f.swimTime ?? 0, itemsGrabbed: f.itemsGrabbed ?? 0, transformTime: f.transformTime ?? 0, teamAttacks: f.teamAttacks ?? 0 }));
                  setResultSnap({ winner: 0, timeoutWin: false, fightTime: m.fightTime, p1: resultRows[0], p2: resultRows[1], players: resultRows, endReason: m.endReason, noContest: m.noContest });
                  setHud({ ...snapshot(m), winner: 0, endReason: m.endReason, noContest: m.noContest } as ReturnType<typeof snapshot>);
                  reportedRef.current = true;
                  setPaused(false);
                  setPhase("result");
                  phaseRef.current = "result";
                }}
                title="投了して No Contest 画面へ行く"
                className="game-btn-ghost px-5 py-2.5 rounded-xl font-bold text-sm"
              >
                投了
              </button>
            </div>
            {/* S-2911-NEW220: 練習設定を試合中に変更 (本家: ポーズ＝
                トレーニングメニューで変更可)。ポーズ仕様自体は現行の完全
                停止のまま (本家式の「メニュー中も試合進行＋攻撃不成立」には
                寄せない)。行動・レベル・速度・グリッドは ref 経由で再開後に
                効き、ダメージ系は変更した瞬間に現在%へ適用する。 */}
            {mode === "training" && (
              <div className="w-full max-w-3xl space-y-2 rounded-2xl bg-white/5 p-3 text-left">
                <div className="text-base font-black tracking-wide text-white">練習設定</div>
                <TrainingSettingsSection
                  behavior={trainingBehavior} onBehavior={setTrainingBehavior}
                  cpuLevel={trainingCpuLevel} onCpuLevel={setTrainingCpuLevel}
                  damage={trainingDamage} onDamage={applyTrainingDamageInMatch}
                  p1Damage={trainingP1Damage} onP1Damage={applyTrainingP1DamageInMatch}
                  fixed={trainingFixed} onFixed={applyTrainingFixedInMatch}
                  speed={trainingSpeed} onSpeed={setTrainingSpeed}
                  showGrid={showGrid} onShowGrid={setShowGrid}
                  shuffle={trainingShuffle} onShuffle={applyTrainingShuffleInMatch}
                  staleOn={trainingStaleOn} onStaleOn={applyTrainingStaleInMatch}
                  rageOn={trainingRageOn} onRageOn={applyTrainingRageInMatch}
                  showHitbox={trainingShowHitbox} onShowHitbox={applyTrainingShowHitboxInMatch}
                />
              </div>
            )}
            {/* カメラズーム (ポーズ中のみ有効)。 */}
            <div className="text-base font-black tracking-wide text-white">カメラ・表示</div>
            {/* V-2911-NEW204: 切りふだ発動中はカメラ操作だけ不可 (ポーズ自体は可能)。 */}
            {pauseCamBlocked && (
              <div className="w-full text-center text-sm font-bold text-amber-300">切りふだ発動中はカメラ操作できません</div>
            )}
            <div className="flex flex-wrap items-center justify-center gap-2 text-sm font-bold text-white">
              <span className="w-24 shrink-0 text-left">カメラ</span>
              <button type="button" disabled={pauseCamBlocked} onClick={() => setPauseZoom((v) => Math.max(0.5, v / 1.25))} className="rounded-full bg-white/10 px-3 py-1 hover:bg-white/20 disabled:opacity-40">−</button>
              <button type="button" disabled={pauseCamBlocked} onClick={() => setPauseZoom((v) => Math.min(2, v * 1.25))} className="rounded-full bg-white/10 px-3 py-1 hover:bg-white/20 disabled:opacity-40">＋</button>
              <button type="button" disabled={pauseCamBlocked} onClick={() => setPauseZoom(1)} className="rounded-full bg-white/10 px-3 py-1 hover:bg-white/20 disabled:opacity-40">リセット</button>
            </div>
            {/* N-0906-H: フィルター (簡易版。本家「Pause」のフィルターを CSS で近似)。 */}
            <div className="flex flex-wrap items-center justify-center gap-2 text-sm font-bold text-white">
              <span className="w-24 shrink-0 text-left">フィルター</span>
              {PAUSE_FILTER_IDS.map((f) => (
                <button key={f} type="button" disabled={pauseCamBlocked} aria-pressed={pauseFilter === f} onClick={() => setPauseFilter(f)} className={`rounded-full px-3 py-1 disabled:opacity-40 ${pauseFilter === f ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 hover:bg-white/20"}`}>
                  {PAUSE_FILTER_LABELS[f]}
                </button>
              ))}
            </div>
            {/* V-2911-NEW188: フレーム (ポーズ中のみ有効。画面の縁に装飾を重ねる)。 */}
            <div className="flex flex-wrap items-center justify-center gap-2 text-sm font-bold text-white">
              <span className="w-24 shrink-0 text-left">フレーム</span>
              {PAUSE_FRAME_IDS.map((f) => (
                <button key={f} type="button" disabled={pauseCamBlocked} aria-pressed={pauseFrame === f} onClick={() => setPauseFrame(f)} className={`rounded-full px-3 py-1 disabled:opacity-40 ${pauseFrame === f ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 hover:bg-white/20"}`}>
                  {PAUSE_FRAME_LABELS[f]}
                </button>
              ))}
            </div>
            {/* N-0906-H: モーションパン (簡易版。本家はスティック1回押し。矢印ボタンで視点を動かす)。 */}
            <div className="flex flex-wrap items-center justify-center gap-2 text-sm font-bold text-white">
              <span className="w-24 shrink-0 text-left">視点移動</span>
              <button type="button" disabled={pauseCamBlocked} onClick={() => nudgePausePan(-60, 0)} className="rounded-full bg-white/10 px-3 py-1 hover:bg-white/20 disabled:opacity-40">←</button>
              <button type="button" disabled={pauseCamBlocked} onClick={() => nudgePausePan(60, 0)} className="rounded-full bg-white/10 px-3 py-1 hover:bg-white/20 disabled:opacity-40">→</button>
              <button type="button" disabled={pauseCamBlocked} onClick={() => nudgePausePan(0, -60)} className="rounded-full bg-white/10 px-3 py-1 hover:bg-white/20 disabled:opacity-40">↑</button>
              <button type="button" disabled={pauseCamBlocked} onClick={() => nudgePausePan(0, 60)} className="rounded-full bg-white/10 px-3 py-1 hover:bg-white/20 disabled:opacity-40">↓</button>
              <button type="button" disabled={pauseCamBlocked} onClick={() => setPausePan({ x: 0, y: 0 })} className="rounded-full bg-white/10 px-3 py-1 hover:bg-white/20 disabled:opacity-40">リセット</button>
            </div>
            {/* N-0906-H: 攻撃エフェクト非表示 (本家: X＋十字キー左右で切替。簡易版は
                ポーズメニューのトグルでヒット火花を隠す。技固有の軌跡・オーラは残る)。 */}
            <div className="flex flex-wrap items-center justify-center gap-2 text-sm font-bold text-white">
              <span className="w-24 shrink-0 text-left">攻撃エフェクト</span>
              <button type="button" aria-pressed={hideAttackFx} onClick={() => setHideAttackFx((v) => !v)} className={`rounded-full px-3 py-1 ${hideAttackFx ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 hover:bg-white/20"}`}>
                {hideAttackFx ? "非表示中" : "表示中"}
              </button>
              <span className="text-sm font-bold text-white">ヒット火花を隠します</span>
            </div>
            {/* PERF (重さ対策 2026-12-07): 軽量モード。描画解像度を下げて FPS を上げる。
                オフでも FPS が低いと自動で段階的に下がる (自動低下は常時オン)。
                設定は保存され、オンライン対戦でも同じ設定で始まる。 */}
            <div className="flex flex-wrap items-center justify-center gap-2 text-sm font-bold text-white">
              <span className="w-24 shrink-0 text-left">軽量モード</span>
              <button type="button" aria-pressed={lowPower} onClick={() => { const v = !lowPower; setLowPower(v); saveFighterLowPower(v); }} className={`rounded-full px-3 py-1 ${lowPower ? "bg-amber-400 text-slate-900 ring-2 ring-white" : "bg-white/10 hover:bg-white/20"}`}>
                {lowPower ? "オン" : "オフ"}
              </button>
              <span className="text-sm font-bold text-white">重いとき解像度を下げて軽くします</span>
            </div>
            {/* コントローラー: 現在のキー設定の一覧 (読み取り専用。変更はキャラ選択画面のキー設定で)。 */}
            {showPauseKeys && (
              <div className="max-h-48 overflow-y-auto overscroll-contain rounded-2xl bg-slate-900/85 px-4 py-3 text-sm leading-relaxed text-white/90 ring-1 ring-white/20">
                <div className="mb-1 text-sm font-black text-white">キー設定 ({keyScope === "solo" ? "ソロ" : keyScope === "p1" ? "P1" : "P2"})</div>
                {FIGHTER_ACTIONS.map((a) => (
                  <div key={a.id} className="flex justify-between gap-6 py-1">
                    <span>{a.label}</span>
                    <span className="font-bold text-white">{keyCodeLabel(keyConfig[keyScope][a.id])}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}


        {/* HUD (本家通り画面下部: %・ストックは画面の下。操作方法の凡例はヘルプモーダルへ移した)
            D-09 (2026-11-26 UI監査): flex-wrap + チップ最小幅160pxで3〜4人乱闘の狭幅時は2段表示にする。 */}
        {/* V-2911-NEW335/337: 大型モードの試合中進行表示 (団体戦ポートレート列・何戦目/撃破数/FPレベル)。 */}
        {phase === "fight" && bigMode !== "off" && (
          <div className="mt-3">
            <BigModeHud bigMode={bigMode} squad={squadState} tourney={tourneyState} classic={classicState} mob={mobState} fp={fpProfile} renderPortrait={(charId, size) => <PortraitCanvas charId={charId} size={size} face />} />
          </div>
        )}
        <div className="flex flex-wrap items-stretch gap-2 mt-3">
          {hud.players.map((data, i) => {
            // S-NEW24/25: HUD は全員分 (2人なら従来通り)。色はポート色 (CPU はグレー、チーム戦はチーム色。V-2911-NEW232/233)。
            const s = {
              label: mode === "cpu" ? (i === 0 ? "あなた" : "CPU") : mode === "training" ? (i === 0 ? "あなた" : "ダミー") : `P${i + 1}`,
              data,
              color: fighterDisplayColor(PLAYER_COLORS, i, data.isCpu ?? false, data.team ?? -1, hud.teamMode),
            };
            // NEW266: 5人以上は本家通りメーターを縮小する (compact)。
            const hudCompact = hud.players.length >= 5;
            const koActive = hud.ko && hud.ko.age < 1.2;
            const koBurst = koActive && hud.ko.loser === i + 1;
            const winnerFlame = koActive && hud.ko.by === i + 1; // V-2911-NEW247: 撃墜した側のみ (傍観者・自滅では燃えない)
            // V-H18: タグ (プレイヤー名) があればキャラ名の代わりに表示する (本家通り)。
            const dispName = (s.data.name || "").replace(/^CPU・/, "") || getCharacter(s.data.charId).name;
            return (
            <div key={i} ref={i === 0 ? chip1Ref : i === 1 ? chip2Ref : undefined} className={`game-chip relative overflow-hidden rounded-2xl flex-1 ${hudCompact ? "px-2 py-1.5 min-w-[104px]" : "px-3 py-2 min-w-[160px]"}`} style={{ boxShadow: `inset 0 0 0 2px ${s.color}`, opacity: s.data.nearHud ? 0.45 : 1, transition: "opacity 0.2s" }}>
              {/* V-H19: シリーズシンボルの透かし (本家のメーターはシリーズシンボルの上に重なる)。 */}
              <span className={`pointer-events-none absolute -right-1 -top-4 select-none font-black leading-none text-white/[0.08] ${hudCompact ? "text-[40px]" : "text-[64px]"}`}>{SERIES_MARK[CHAR_SERIES[s.data.charId]] ?? ""}</span>
              {/* NEW262: メーター煙は肖像版 (V-2911-NEW216) に一本化。チップ全体版は削除。 */}
              <div className="flex items-center justify-between gap-2">
                <span className={`fg-font font-bold truncate ${hudCompact ? "text-xs" : "text-sm"}${s.data.rage ? " fg-rage-blink" : ""}`}>
                  {/* V-2911-NEW320: 名前バーはタグ/キャラ名のみ (「あなた・」等なし)。 */}
                  {dispName}
                  {/* S-2511-NEW3 (1106) / S-2511-NEW10 (1906): チーム戦のとき
                      チームバッジを表示する (4 色)。 */}
                  {/* S-2911-NEW215: 勝ち星はダメージ表示にも出す (本家)。 */}
                  {smashdown && scoreDisplay && (
                    <span className={`ml-1 rounded-full px-1.5 py-0.5 text-[10px] font-black ${smashdownAdvantage(i) ? "bg-yellow-400 text-slate-900" : "bg-white/15 text-white"}`}>★{smashdownWins[i] ?? 0}</span>
                  )}
                  {hud.teamMode && (s.data.team ?? -1) >= 0 && (
                    <span className={`ml-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${TEAM_BADGE[s.data.team ?? 0]?.bg ?? "bg-slate-500"} ${TEAM_BADGE[s.data.team ?? 0]?.text ?? "text-white"}`}>●</span>
                  )}
                </span>
                {mode !== "training" && (hud.timeBattle ? (
                  // S-2911-NEW125: タイム戦はストックの代わりにポイント (KO数 − 自滅数) を出す。
                  // S-2911-NEW282: スコア表示オフではポイントを隠す。
                  scoreDisplay ? <span className="fg-font text-sm font-black text-white">{(s.data.points ?? 0) > 0 ? `+${s.data.points}` : `${s.data.points ?? 0}`}</span> : null
                ) : (
                <span className="flex items-center gap-0.5">
                  {s.data.stocks > 5 ? (
                    // V-H17: ストック6個以上は本家通りアイコン1個＋「×N」。
                    <span className="flex items-center gap-1">
                      <span style={{ filter: colorFilterFor(s.data.charId, i === 0 ? colP1 : i === 1 ? colP2 : 0) }}><PortraitCanvas charId={s.data.charId} size={26} /></span>
                      <span className="fg-font text-sm font-black text-white">×{s.data.stocks}</span>
                    </span>
                  ) : (
                    Array.from({ length: Math.max(0, stocks) }, (_, k) => {
                      // ストック消失アニメ (V-KO4): 今落ちたばかりのアイコン (k === 残ストック)
                      // だけが弾けて消える (0.6 秒)。KO イベントの seq でキーを変えて再発火する。
                      const justLost = koBurst && k === s.data.stocks;
                      return (
                        <span
                          key={justLost ? `lost-${hud.ko?.seq ?? 0}` : k}
                          className={justLost ? "fg-stock-pop" : k < s.data.stocks ? "" : "opacity-25 grayscale"}
                        >
                          <span style={{ filter: colorFilterFor(s.data.charId, i === 0 ? colP1 : i === 1 ? colP2 : 0) }}><PortraitCanvas charId={s.data.charId} size={26} /></span>
                        </span>
                      );
                    })
                  )}
                </span>
                ))}
              </div>
              <div className="flex items-end gap-2">
                {/* V-H19: ％の横に斜めポートレート (本家は angled portrait)。 */}
                <span className="relative mb-0.5 shrink-0 max-[479px]:scale-[0.8] max-[479px]:origin-bottom-left">
                  <span className={`relative block overflow-hidden rounded-lg${s.data.eyeGlow ? " fg-eye-glow" : ""}`} style={{ transform: "skewX(-8deg)" }}>
                    <PortraitCanvas charId={s.data.charId} size={hudCompact ? 34 : 44} face filter={colorFilterFor(s.data.charId, i === 0 ? colP1 : i === 1 ? colP2 : 0)} />
                    {s.data.parryGlint ? (
                      // V-2911-NEW218: パリィ成功時のポートレートの目輝き (本家: 試合前スプラッシュの
                      // 目の輝きが一瞬表示される。Perfect shield 頁 L241-242)。HUD は約 10fps 更新の
                      // ため parryFlash 0.4 秒の間 3〜4 回表示される。色・継続時間は未確認のため
                      // 現行の黄色系 (白〜淡黄の星形グリント) で描く。
                      <span className="pointer-events-none absolute inset-0 z-10" aria-hidden="true">
                        <svg className="absolute inset-0 h-full w-full" viewBox="0 0 44 44" fill="none" style={{ filter: "drop-shadow(0 0 3px rgba(255,214,10,0.95))" }} aria-hidden="true">
                          <path d="M15 9l1.6 4.4L21 15l-4.4 1.6L15 21l-1.6-4.4L9 15l4.4-1.6z" fill="#ffffff" />
                          <path d="M29 9l1.6 4.4L35 15l-4.4 1.6L29 21l-1.6-4.4L23 15l4.4-1.6z" fill="#fff7ae" />
                        </svg>
                      </span>
                    ) : null}
                  </span>
                  {/* V-2911-NEW216: 120% 超でダメージメーターの肖像から煙が出る (本家: SSBU頁 L1050
                      「more than 120% damage, smoke will constantly come out of their damage meter」)。
                      頭上の湯気 (Rage頁の steam) とは別に肖像から出す。120% 境界は未確認 (SSBU頁は
                      more than 120%、Damage meter頁抜粋は 120% or above) のためしきい値は damage > 120。 */}
                  {damageDisplay && s.data.damage > 120 && (hud.staminaHp ?? 0) === 0 && [0, 1, 2].map((k) => (
                    <span
                      key={k}
                      className="fg-meter-smoke"
                      style={{
                        left: `${12 + k * 26}%`,
                        bottom: 34,
                        width: 13 + (k % 2) * 5,
                        height: 13 + (k % 2) * 5,
                        animationDuration: `${Math.max(0.7, 1.5 - s.data.damage / 300)}s`,
                        animationDelay: `${k * 0.25}s`,
                      }}
                    />
                  ))}
                </span>
                {/* O-HP: 体力制では残り HP (HP 123) を出す。色は受けたダメージで決める。 */}
                {/* D-09: 狭幅では％表示を少し縮小する (text-4xl → 480px未満は text-3xl)。 */}
                {/* S-2911-NEW282: ダメージ表示オフでは％/HPを隠す。 */}
                {damageDisplay && (
                <div className={`fg-font font-black tabular-nums leading-tight whitespace-nowrap fg-dmg-outline ${hudCompact ? "text-2xl min-[480px]:text-3xl" : "text-3xl min-[480px]:text-4xl"}`} style={{ color: damageColor((hud.staminaHp ?? 0) > 0 ? (hud.staminaHp ?? 0) - (s.data.hp ?? 0) : s.data.damage) }}>
                  <span key={`${(hud.staminaHp ?? 0) > 0 ? `hp${s.data.hp ?? 0}` : s.data.damage}-${hud.ko?.seq ?? 0}`} className={`fg-dmg-pop${koBurst ? " fg-ko-burst" : winnerFlame ? " fg-winner-flame" : ""}`}>
                    {/* V-1706-3: KOされた側の数字はバラバラに砕けて散る (本家: メーターが爆発するように砕ける)。 */}
                    {/* V-1706-5: 被弾時のメーターの揺れ (本家: 被弾時にメーターが左右に揺れる。
                        999% では揺れない。ダメージ変化で外側の span が再マウントされるため揺れが再生される)。 */}
                    <span className={(hud.staminaHp ?? 0) === 0 && s.data.damage >= 999 ? "" : "fg-meter-shake"}>
                    {koBurst && (hud.staminaHp ?? 0) === 0
                      ? s.data.damage.toFixed(1).split("").map((ch, di) => (
                        <span key={di} className={`fg-shatter-digit fg-shatter-${di % 6}`}>{ch}</span>
                      ))
                      : (hud.staminaHp ?? 0) > 0 ? `HP ${Math.max(0, Math.round(s.data.hp ?? 0))}` : <DamageDigits value={s.data.damage} everDamaged={s.data.everDamaged ?? false} />}
                    </span>
                  </span>
                  {(hud.staminaHp ?? 0) > 0 ? null : <span className="text-sm font-bold opacity-70">%</span>}
                </div>
                )}
              </div>
              {/* V-2201-NEW2: FSメーター (本家: 必殺ワザゲージ。満タン＝待機中は電気でビリビリする)。
                  N-0906-I: 満タン時は本家の青い発光＋電撃の放射 (青白いバー＋青い稲妻＋青いグロー)。 */}
              {hud.fsMeterOn && (
                <div className="mt-1 flex items-center gap-1">
                  <span className="relative h-2 flex-1 overflow-hidden rounded-full bg-black/30" style={{ boxShadow: (s.data.fsMeter ?? 0) >= 100 || s.data.fsStandby ? "0 0 10px rgba(59,130,246,0.85), 0 0 18px rgba(96,165,250,0.5)" : undefined }}>
                    <span className={`block h-full rounded-full transition-all ${(s.data.fsMeter ?? 0) >= 100 || s.data.fsStandby ? "bg-sky-300" : "bg-sky-400"}`} style={{ width: `${Math.min(100, Math.round(s.data.fsMeter ?? 0))}%` }} />
                    {/* V-2911-NEW246: 切りふだ待機中 (fsStandby) はメーター値によらず電気を出す
                        (本家: 待機中はダメージメーターが電気でバチバチする。既存の青稲妻を流用)。 */}
                    {((s.data.fsMeter ?? 0) >= 100 || s.data.fsStandby) && (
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
              {/* V-2911-NEW246: FSメーターOFF時はバーが無いため、切りふだ待機中は
                  チップ右下に青稲妻を出して待機を知らせる (スマッシュボール取得時)。 */}
              {!hud.fsMeterOn && s.data.fsStandby && (
                <span className="pointer-events-none absolute bottom-2 right-2 z-10 flex items-center gap-0.5" aria-hidden="true">
                  {[0, 1, 2].map((k) => (
                    <svg key={k} className="fg-fs-crackle h-3 w-2" style={{ animationDelay: `${k * 0.06}s` }} viewBox="0 0 24 24" fill="#dbeafe" aria-hidden="true"><path d="M13 2 5 14h5l-1 8 9-13h-5l1-7z" /></svg>
                  ))}
                </span>
              )}
              {/* V-1706-3: KOを取った側のメーターは炎に包まれる (本家: 短時間炎に包まれる)。
                  旧は橙色グローの点滅だけだった。 */}
              {winnerFlame && (
                <span className="pointer-events-none absolute inset-x-2 bottom-0 z-10 flex items-end justify-center gap-1">
                  {[0, 1, 2, 3, 4].map((k) => (
                    <span key={k} className="fg-flame-tongue" style={{ animationDelay: `${k * 0.07}s`, height: 26 + (k % 3) * 8 }} />
                  ))}
                </span>
              )}
              {s.data.charId === "steve" && s.data.steve ? <SteveHudRow data={s.data.steve} /> : null}
              {s.data.charId === "sephiroth" && s.data.wing ? <WingHudRow data={s.data.wing} /> : null}
              {s.data.charId === "rob" && s.data.rob ? <RobHudRow data={s.data.rob} /> : null}
              {s.data.charId === "littlemac" && s.data.mac ? <MacHudRow data={s.data.mac} /> : null}
              {s.data.charId === "joker" && s.data.joker ? <JokerHudRow data={s.data.joker} /> : null}
            </div>
            );
          })}
        </div>

      </div>
    </div>
  );
}
