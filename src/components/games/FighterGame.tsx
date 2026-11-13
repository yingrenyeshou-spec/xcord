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
  EMPTY_INPUT, STAGES, attackDefOf, cpuInputByLevel, createMatch, damageColor, drainEvents,
  getMoveDef, getStage, hitboxCenter, stepMatch,
  type AttackKind, type FighterInput, type MatchState, type StageDef, type StagePlatform,
} from "@/lib/fighterEngine";
import {
  CHARACTER_LIST, cpuNumberLabel, getCharacter, type CharacterId,
} from "@/lib/fighterCharacters";
import { reportGameResult } from "@/lib/gameStats";

type Mode = "cpu" | "two";
type Phase = "select" | "fight" | "result";
type FighterPose = "idle" | "attack" | "shield" | "dizzy" | "ledge" | "taunt" | "crouch";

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
  /** しゃがみ量 0..1 */
  crouch: number;
  /** 攻撃の段階 (ため・振り・後隙)。攻撃中でなければ null */
  attackPhase: "windup" | "active" | "recovery" | null;
  /** 走行度 0..1 (0=歩行速度以下、1=全力疾走)。歩幅・前傾・腕振りの強さに使う */
  runFrac: number;
  /** 吹っ飛びの回転 (ラジアン)。タンブル中に揺れる。描画で lean に加算する */
  tumble: number;
  /** スマッシュのため量 0..1 (離した技の charge / ため中の経過) */
  charge: number;
  /** シールドブレイクの星 0..1 (描画で頭上に星を出す) */
  stars: number;
};

const IDLE_ANIM: FighterAnim = {
  walkPhase: 0, walkAmp: 0, lean: 0, bobY: 0, scaleY: 1, scaleX: 1,
  legFwdX: 0, legFwdLift: 0, legBackX: 0, legBackLift: 0,
  armReach: 0, armUp: 0, armBackReach: 0, crouch: 0, attackPhase: null,
  runFrac: 0, tumble: 0, charge: 0, stars: 0,
};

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

  // --- 待機: 呼吸の上下 ---
  a.bobY = Math.sin(t * 5) * 1.5;

  // --- 歩行 / 走行: 移動距離から位相を取る (止まれば足も止まる) ---
  // 歩行と走行で見た目を変える: 走行 (runFrac→1) は歩幅・足の上げ幅・前傾・腕振り
  // が大きくなる。位相の進み自体は速度に比例するので、走れば足の回転も速くなる。
  if (f.grounded && canAct && !f.attack && !f.dodge && !f.shielding && speed > 30) {
    a.walkAmp = Math.min(1, speed / 650);
    a.walkPhase = f.x * 0.045;
    const s1 = Math.sin(a.walkPhase);
    const s2 = Math.sin(a.walkPhase + Math.PI);
    const stride = 7 + 5 * runFrac;
    const lift = 6 + 4 * runFrac;
    a.legFwdX = s1 * stride * a.walkAmp;
    a.legFwdLift = Math.max(0, s2) * lift * a.walkAmp;
    a.legBackX = s2 * stride * a.walkAmp;
    a.legBackLift = Math.max(0, s1) * lift * a.walkAmp;
    a.lean = 0.05 + 0.08 * a.walkAmp + 0.1 * runFrac; // 走るほど前傾
    a.bobY = Math.abs(s1) * 2 * a.walkAmp * (1 + 0.3 * runFrac);
    a.armReach = (0.15 + 0.45 * runFrac) * a.walkAmp;
    a.armBackReach = -(0.15 + 0.45 * runFrac) * a.walkAmp;
  }

  // --- ジャンプスクワット: しゃがんでから伸びる ---
  if (f.jumpSquat > 0) {
    a.crouch = 0.5;
    a.scaleY = 1.04;
    a.scaleX = 0.97;
  }

  // --- 空中: 上昇は足をたたんで伸びる / 落下は足を伸ばす ---
  if (!f.grounded && f.respawn <= 0) {
    if (f.vy < -100) {
      // 上昇
      a.scaleY = 1.06; a.scaleX = 0.96;
      a.legFwdLift = 7; a.legBackLift = 5;
      a.legFwdX = 3; a.legBackX = -3;
      a.armUp = 0.3;
      a.bobY = 0;
    } else if (f.vy > 100) {
      // 落下 (急降下はさらに伸びて前に倒れる)
      a.scaleY = f.fastFall ? 1.08 : 1.03; a.scaleX = f.fastFall ? 0.95 : 0.98;
      a.legFwdLift = -3; a.legBackLift = -3;
      a.legFwdX = 4; a.legBackX = -2;
      a.lean = f.fastFall ? 0.14 : 0.05;
      a.bobY = 0;
    }
    // 空中回避: 体を丸める
    if (f.dodge && f.dodge.kind === "air") {
      a.scaleY = 0.92; a.scaleX = 1.05;
      a.legFwdLift = 8; a.legBackLift = 8;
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
    a.crouch = 1;
    a.lean = 0.06;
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
      a.lean = phase === "windup" ? -0.16 - charge * 0.06 : reach(-0.16, 0.18, 0.05);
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
      a.lean = reach(-0.05, k === "dash" ? 0.16 : 0.12, 0.02);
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
      a.lean = 0.1;
      a.scaleY = 1.05; a.scaleX = 0.96;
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
      a.lean = 0.15;
      a.legFwdX = 6;
    } else {
      // neutralB / special / grab 系: 前に手を出す
      a.armReach = reach(0.1, 0.85, 0.3);
      a.lean = 0.06;
    }
    // 振りの瞬間は少しだけ体を伸ばす
    if (phase === "active") a.scaleY = Math.max(a.scaleY, 1.02);
  }

  // --- 被弾: のけぞる。ヒットストップ中 (flashing) は体を反らせて震える ---
  if (f.flashing > 0 || f.hitstun > 0) {
    a.lean = -0.16;
    a.armUp = 0.4;
    a.armReach = -0.2;
    if (f.flashing > 0) a.bobY += Math.sin(t * 60) * 1.2;
    if (f.hitstun > 0 && !f.grounded) {
      a.legFwdLift = 5; a.legBackLift = 5; // 吹っ飛び中は足をたたむ
      a.scaleY = 1.03;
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

  // --- シールド: ガード姿勢 (少ししゃがんで両腕を前に) ---
  if (f.shielding) {
    a.crouch = Math.max(a.crouch, 0.35);
    a.armReach = 0.45;
    a.armBackReach = 0.45;
    a.armUp = 0.25;
    a.lean = 0.03;
  }

  // --- 回避: その場はしゃがむ / ロールは前に倒れる ---
  if (f.dodge && f.dodge.kind !== "air") {
    a.crouch = 0.65;
    a.lean = f.dodge.kind === "roll" ? 0.2 * f.dodge.dir * f.facing : 0;
    a.scaleY = 0.94; a.scaleX = 1.05;
  }

  // --- がけつかまり: ぶら下がり (両腕を上げ、足をたたむ) ---
  if (f.ledge) {
    a.armUp = 1;
    a.armReach = 0.25;
    a.armBackReach = 0.25;
    a.legFwdLift = 8; a.legBackLift = 8;
    a.lean = -0.08;
    a.scaleY = 1.02;
    a.bobY = Math.sin(t * 3) * 1.2; // ぶら下がってゆらゆら
  }

  // --- アピール: 片手を上げる ---
  if (f.tauntT > 0) {
    a.armUp = 1;
    a.armReach = 0.3;
    a.lean = -0.05;
    a.bobY = -3;
  }

  // --- シールドブレイク (気絶): ふらふら + 頭上に星 ---
  if (dizzy) {
    a.lean = Math.sin(t * 8) * 0.08 - 0.1;
    a.bobY = Math.sin(t * 8) * 1.5;
    a.armUp = 0.5;
    a.stars = 0.75 + 0.25 * Math.sin(t * 6);
  }

  // --- つかまれている: もがく / つかんでいる: 腕を前に ---
  if (f.grabbedBy != null) {
    a.legFwdLift = 6; a.legBackLift = 6;
    a.bobY += Math.sin(t * 25) * 1.5;
    a.armUp = 0.6;
  } else if (f.grabbing != null) {
    a.armReach = 0.6;
  }

  // --- DK ジャイアントパンチため: 腕を後ろに引く ---
  if (f.punchCharging) {
    a.armReach = -0.3 - f.punchCharge * 0.4;
    a.lean = -0.1;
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
const SOLO_KEYS = { left: "KeyA", right: "KeyD", jump: "Space", up: "KeyW", shield: "KeyL", attack: "KeyJ", special: "KeyK", grab: "KeyU", taunt: "KeyI", down: "KeyS" };
// 2人対戦モード専用の分割配置 (2人モードを選んだときだけ使う)。こちらも
// 下とシールドは別キーにしている (1P: 下 S / シールド 左Shift、2P: 下 ↓ / シールド Enter)。
const P1_KEYS = { left: "KeyA", right: "KeyD", jump: "KeyW", up: "KeyE", shield: "ShiftLeft", attack: "KeyF", special: "KeyG", grab: "KeyR", taunt: "KeyT", down: "KeyS" };
const P2_KEYS = { left: "ArrowLeft", right: "ArrowRight", jump: "ArrowUp", up: "ShiftRight", shield: "Enter", attack: "Slash", special: "Period", grab: "Comma", taunt: "KeyM", down: "ArrowDown" };

const STAGE_W = 1280;
const STAGE_H = 720;

// P1/P2 の識別色 (HUD・リング・マーカーで共通)。
const PLAYER_COLORS = ["#7c5cff", "#ff5c8a"];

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

function drawEyes(ctx: Ctx, x1: number, x2: number, y: number, dizzy: boolean, r = 2.6) {
  if (dizzy) {
    ctx.strokeStyle = "#141226";
    ctx.lineWidth = 2;
    for (const x of [x1, x2]) {
      ctx.beginPath();
      ctx.moveTo(x - r, y - r);
      ctx.lineTo(x + r, y + r);
      ctx.moveTo(x + r, y - r);
      ctx.lineTo(x - r, y + r);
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

function drawCharacter(
  ctx: Ctx, charId: CharacterId, cx: number, cy: number, size: number,
  facing: 1 | -1, t: number, pose: FighterPose, anim: FighterAnim = IDLE_ANIM,
) {
  const ch = getCharacter(charId);
  const c = ch.colors;
  const dizzy = pose === "dizzy";
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(facing, 1);
  const u = size / 66;
  ctx.scale(u, u);
  // 動き: 前傾・呼吸・スカッシュ&ストレッチ・しゃがみをアニメから取る。
  // しゃがみは縦を 0.86 倍まで潰す (以前の pose による scale と同じ量)。
  const squashY = anim.scaleY * (1 - 0.14 * anim.crouch);
  const squashX = anim.scaleX * (1 + 0.07 * anim.crouch);
  ctx.rotate(anim.lean + anim.tumble);
  ctx.translate(0, anim.bobY);
  ctx.scale(squashX, squashY);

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
    circle(ctx, -19 + anim.armBackReach * 6, -2, 5);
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
    drawEyes(ctx, 4, 12, -23, dizzy);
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
    circle(ctx, -19 + anim.armBackReach * 6, -2, 5);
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
    drawEyes(ctx, 3, 11, -22, dizzy);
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
    // 目
    ctx.fillStyle = "#141226";
    ellipse(ctx, -7, -8, 2.6, 4.2);
    ellipse(ctx, 7, -8, 2.6, 4.2);
    ctx.fillStyle = "#ffffff";
    circle(ctx, -6, -10, 1.2);
    circle(ctx, 8, -10, 1.2);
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
    circle(ctx, -20 + anim.armBackReach * 5, 4, 4);
    if (pose === "attack") {
      circle(ctx, 20 + anim.armReach * 10, -2 - anim.armUp * 8, 5);
      // 電気の火花
      ctx.fillStyle = "#fff3a3";
      drawStar(ctx, 28 + anim.armReach * 10, -6 - anim.armUp * 8, 7, 3, 5);
    } else {
      circle(ctx, 20 + anim.armReach * 5, 4 - anim.armUp * 5, 4);
    }
  } else if (charId === "kirby") {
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
    circle(ctx, -22 + anim.armBackReach * 5, 2, 5);
    if (pose === "attack") {
      circle(ctx, 20 + anim.armReach * 10, -2 - anim.armUp * 8, 5);
    } else {
      circle(ctx, 22 + anim.armReach * 5, 2 - anim.armUp * 5, 5);
    }
    // 目
    if (dizzy) {
      drawEyes(ctx, -6, 6, -8, true);
    } else {
      ctx.fillStyle = "#1971c2";
      ellipse(ctx, -6, -8, 3, 6);
      ellipse(ctx, 6, -8, 3, 6);
      ctx.fillStyle = "#ffffff";
      circle(ctx, -5, -11, 1.4);
      circle(ctx, 7, -11, 1.4);
    }
    // 口
    ctx.fillStyle = "#a61e4d";
    ellipse(ctx, 0, 3, 3, 4);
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
    rr(ctx, -26 + anim.armBackReach * 5, -2, 9, 22, 4);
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
    drawEyes(ctx, 1, 9, -26, dizzy, 2.2);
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
    circle(ctx, -18 + anim.armBackReach * 5, 0, 5);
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
    // 目
    ctx.fillStyle = "#2b8a3e";
    circle(ctx, 2, -23, 2.4);
    circle(ctx, 10, -23, 2.4);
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
  // シールドブレイクの星 (頭上で回る。Online 側と同じ見た目)
  if (anim.stars > 0) {
    ctx.save();
    ctx.globalAlpha = anim.stars;
    ctx.fillStyle = "#ffd60a";
    for (let i = 0; i < 3; i++) {
      const sa = t * 6 + (i * Math.PI * 2) / 3;
      drawStar(ctx, Math.cos(sa) * 16, -40 + Math.sin(sa) * 5, 4.5, 2, 5);
    }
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

function drawStage(ctx: Ctx, stageId: string, t: number, shake: number, platforms?: StagePlatform[]) {
  const stage = getStage(stageId);
  // 動く足場は state.platforms (ライブ位置) を描く。未対応の古い状態では静的レイアウトにフォールバック。
  const live = platforms ?? stage.platforms;
  ctx.save();
  if (shake > 0.01) {
    ctx.translate((Math.random() - 0.5) * 22 * shake, (Math.random() - 0.5) * 22 * shake);
  }
  const grad = ctx.createLinearGradient(0, 0, 0, STAGE_H);
  if (stage.theme === "dusk") {
    grad.addColorStop(0, "#1b1740");
    grad.addColorStop(0.45, "#3b2a63");
    grad.addColorStop(0.75, "#7a4a74");
    grad.addColorStop(1, "#241b3c");
  } else if (stage.theme === "sky") {
    grad.addColorStop(0, "#0d2a4a");
    grad.addColorStop(0.5, "#1c5b86");
    grad.addColorStop(1, "#0b1b2e");
  } else {
    grad.addColorStop(0, "#2a0e12");
    grad.addColorStop(0.5, "#7a2413");
    grad.addColorStop(1, "#180708");
  }
  ctx.fillStyle = grad;
  // カメラが引いたときにも画面端が透けないよう、ステージより広く塗る
  ctx.fillRect(-500, -400, STAGE_W + 1000, STAGE_H + 800);

  // 背景の光は控えめに (ファイターが埋もれないよう数を減らし暗くする)。
  for (let i = 0; i < 3; i++) {
    const x = ((i * 397 + t * (10 + i * 4)) % (STAGE_W + 400)) - 200;
    const y = 90 + i * 90;
    const g = ctx.createRadialGradient(x, y, 0, x, y, 170);
    g.addColorStop(0, "rgba(255,255,255,0.05)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, 170, 0, Math.PI * 2);
    ctx.fill();
  }
  // 背景全体を少し暗くしてファイターを浮かせる (足場はこの後に描くので影響しない)。
  ctx.fillStyle = "rgba(8,6,20,0.22)";
  ctx.fillRect(-500, -400, STAGE_W + 1000, STAGE_H + 800);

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
    if (p.oneWay) {
      ctx.fillStyle = "rgba(140,190,255,0.22)";
      ctx.fill();
      ctx.strokeStyle = "rgba(190,225,255,0.75)";
      ctx.lineWidth = 3;
      ctx.stroke();
    } else {
      ctx.fillStyle = stage.theme === "ember" ? "rgba(60,22,18,0.95)" : "rgba(22,18,44,0.95)";
      ctx.fill();
      ctx.strokeStyle = stage.theme === "ember" ? "rgba(255,150,80,0.65)" : "rgba(150,170,255,0.5)";
      ctx.lineWidth = 4;
      ctx.stroke();
    }
  }
  ctx.restore();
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
      ctx.strokeStyle = "#ffe066";
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(p.x - 8, p.y - 70);
      ctx.lineTo(p.x + 8, p.y - 30);
      ctx.lineTo(p.x - 8, p.y + 5);
      ctx.lineTo(p.x + 6, p.y + 30);
      ctx.stroke();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(p.x - 8, p.y - 70);
      ctx.lineTo(p.x + 8, p.y - 30);
      ctx.lineTo(p.x - 8, p.y + 5);
      ctx.lineTo(p.x + 6, p.y + 30);
      ctx.stroke();
    } else if (p.kind === "star") {
      ctx.fillStyle = "#ffd60a";
      drawStar(ctx, p.x, p.y, p.radius + 6, p.radius * 0.45, 5);
      ctx.fillStyle = "#ffffff";
      drawStar(ctx, p.x, p.y, p.radius * 0.45, p.radius * 0.2, 5);
    } else if (p.kind === "blaster") {
      ctx.fillStyle = "#ff2e63";
      ellipse(ctx, p.x, p.y, 14, 4);
      ctx.fillStyle = "#ffffff";
      ellipse(ctx, p.x, p.y, 7, 2);
    } else if (p.kind === "wave") {
      ctx.strokeStyle = "rgba(165,216,255,0.9)";
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius + 8, -0.9, 0.9);
      ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      circle(ctx, p.x, p.y, 5);
    }
    ctx.restore();
  }
}

function drawFighter(ctx: Ctx, f: MatchState["fighters"][number], t: number, playerColor: string) {
  if (f.stocks <= 0) return;
  if (f.respawn > 0) {
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = getCharacter(f.charId).colors.main;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(f.x + f.w / 2, f.y + f.h / 2, f.h * 0.55, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    return;
  }
  ctx.save();
  if (f.invuln > 0) ctx.globalAlpha = 0.45 + Math.sin(t * 30) * 0.25;
  const cx = f.x + f.w / 2;
  const cy = f.y + f.h / 2;

  if (f.grounded) {
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.beginPath();
    ctx.ellipse(cx, f.y + f.h + 4, f.w * 0.68, 8, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // しゃがみ: 下を押して地上に静止しているとき (エンジンにしゃがみ状態はない)。
  const crouching = f.grounded && f.prevDown && f.hitstun <= 0 && !f.attack && !f.dodge && !f.shielding && Math.abs(f.vx) < 30;
  const pose: FighterPose =
    f.shieldBreak > 0 ? "dizzy"
    : f.ledge ? "ledge"
    : f.tauntT > 0 ? "taunt"
    : f.attack ? "attack"
    : f.shielding ? "shield"
    : crouching ? "crouch"
    : "idle";
  // 動き: エンジンの状態からその瞬間のポーズを決める。
  const anim = computeFighterAnim(f, t);
  // 見やすく: 少し大きく描き、ドロップシャドウを付ける。
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.65)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 5;
  drawCharacter(ctx, f.charId, cx, cy, f.h * 1.25, f.facing, t, pose, anim);
  ctx.restore();

  // 被弾フラッシュ
  if (f.flashing > 0) {
    ctx.save();
    ctx.globalAlpha = 0.45;
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.ellipse(cx, cy, f.w * 0.75, f.h * 0.69, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // ため中のオーラ
  const charge = f.smashCharge ? Math.min(1, f.smashCharge.t) : f.punchCharging ? f.punchCharge : 0;
  const charging = !!f.smashCharge || f.punchCharging;
  if (charging) {
    ctx.save();
    ctx.globalAlpha = 0.35 + charge * 0.45;
    ctx.strokeStyle = charge >= 1 ? "#ffd60a" : "#ffffff";
    ctx.lineWidth = 3 + charge * 3;
    ctx.beginPath();
    ctx.arc(cx, cy, f.h * 0.68 + charge * 14 + Math.sin(t * 20) * 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 攻撃の判定の可視化
  if (f.attack) {
    const def = attackDefOf(f, f.attack.kind);
    const hb = hitboxCenter(f, def);
    const inActive = f.attack.t >= def.startup && f.attack.t <= def.startup + def.active;
    const prog = Math.min(1, f.attack.t / (def.startup + def.active + def.recovery));
    ctx.save();
    ctx.globalAlpha = inActive ? 0.9 : 0.35;
    ctx.strokeStyle = f.attack.kind.endsWith("B") ? "#ffd60a" : inActive ? "#ffffff" : "rgba(255,255,255,0.5)";
    ctx.lineWidth = inActive ? 7 : 4;
    ctx.beginPath();
    ctx.arc(cx, hb.y, 22 + prog * 26, (-0.9 + f.facing) * 0.5, (0.9 + f.facing) * 0.5);
    ctx.stroke();
    if (inActive) {
      const g = ctx.createRadialGradient(hb.x, hb.y, 0, hb.x, hb.y, def.radius);
      g.addColorStop(0, "rgba(255,255,255,0.55)");
      g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(hb.x, hb.y, def.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // シールドバブル (残量で小さくなる)
  if (f.shielding) {
    ctx.save();
    ctx.globalAlpha = 0.25 + (f.shield / 100) * 0.25;
    ctx.fillStyle = "#67e8f9";
    ctx.beginPath();
    ctx.ellipse(cx, cy, f.w * 1.25 * (0.6 + (f.shield / 100) * 0.4), f.h * 1.25 * (0.55 + (f.shield / 100) * 0.25), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // シールドブレイクの星
  if (f.shieldBreak > 0) {
    ctx.save();
    ctx.fillStyle = "#ffd60a";
    for (let i = 0; i < 3; i++) {
      const a = t * 6 + (i * Math.PI * 2) / 3;
      const sx = cx + Math.cos(a) * 30;
      const sy = f.y - 6 + Math.sin(a) * 8;
      drawStar(ctx, sx, sy, 7, 3, 5);
    }
    ctx.restore();
  }
  // 見やすく: 体の輪郭 (暗い縁取り) + プレイヤー色リング + 向きマーカー。
  ctx.save();
  ctx.lineWidth = 5;
  ctx.strokeStyle = "rgba(0,0,0,0.5)";
  ctx.beginPath();
  ctx.ellipse(cx, cy, f.w * 0.78, f.h * 0.7, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = playerColor;
  ctx.globalAlpha = 0.9;
  ctx.beginPath();
  ctx.ellipse(cx, cy, f.w * 0.78 + 5, f.h * 0.7 + 5, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
  // 向きマーカー (頭上の小さな三角。向いている方向を指す)。
  ctx.save();
  ctx.fillStyle = playerColor;
  ctx.strokeStyle = "rgba(0,0,0,0.6)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  const triX = cx + f.facing * 8;
  const triY = f.y - 16;
  ctx.moveTo(triX + f.facing * 9, triY);
  ctx.lineTo(triX - f.facing * 6, triY - 6);
  ctx.lineTo(triX - f.facing * 6, triY + 6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  ctx.restore();
}

function PortraitCanvas({ charId, size = 72 }: { charId: CharacterId; size?: number }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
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
    const ch = getCharacter(charId);
    ctx.fillStyle = `${ch.colors.main}2e`;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2);
    ctx.fill();
    drawCharacter(ctx, charId, size / 2, size / 2 + 5, size * 0.82, 1, 0.4, "idle", IDLE_ANIM);
  }, [charId, size]);
  return <canvas ref={ref} style={{ width: size, height: size }} />;
}

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.ceil(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// ---- ステージ選択 (エンジンの STAGES をそのまま読む。増えたら自動で出る) ----

/** 足場の構成から短い説明を作る (例: 広い足場・すり抜け足場3つ / 平ら)。 */
function stageDesc(stage: StageDef): string {
  const oneWay = stage.platforms.filter((p) => p.oneWay).length;
  const main = stage.platforms.find((p) => !p.oneWay);
  const widthLabel = !main ? "足場なし" : main.w >= 950 ? "広い足場" : main.w <= 600 ? "狭い足場" : "標準の足場";
  const platLabel = oneWay === 0 ? "平ら" : `すり抜け足場${oneWay}つ`;
  return `${widthLabel}・${platLabel}`;
}

/** ステージの足場レイアウトを小さく描くプレビュー。 */
function StagePreview({ stageId }: { stageId: string }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const stage = getStage(stageId);
    const W = 220;
    const H = 124;
    const dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
    c.width = W * dpr;
    c.height = H * dpr;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = stage.theme === "dusk" ? "#3b2a63" : stage.theme === "sky" ? "#1c5b86" : "#7a2413";
    ctx.fillRect(0, 0, W, H);
    const sx = W / stage.width;
    const sy = H / stage.height;
    for (const p of stage.platforms) {
      ctx.fillStyle = p.oneWay ? "rgba(190,225,255,0.9)" : "rgba(18,16,40,0.95)";
      ctx.fillRect(p.x * sx, p.y * sy, Math.max(2, p.w * sx), Math.max(3, p.h * sy));
    }
    ctx.fillStyle = "#ffd60a";
    for (const s of stage.spawns) {
      ctx.beginPath();
      ctx.arc(s.x * sx, (s.y + 24) * sy, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [stageId]);
  return <canvas ref={ref} className="block w-full h-auto" style={{ aspectRatio: "220 / 124" }} />;
}

function StageSelectGrid({ stageId, onSelect }: { stageId: string; onSelect: (id: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {STAGES.map((s) => (
        <button
          key={s.id}
          type="button"
          onClick={() => onSelect(s.id)}
          className={`relative rounded-2xl overflow-hidden text-left ring-2 transition active:scale-[0.98] ${
            stageId === s.id ? "ring-4 ring-yellow-300 scale-[1.03] shadow-[0_0_24px_rgba(255,214,10,0.45)]" : "ring-transparent hover:ring-white/40 hover:scale-[1.02]"
          }`}
        >
          <StagePreview stageId={s.id} />
          {stageId === s.id && (
            <span className="absolute right-2 top-2 rounded-full bg-yellow-300 px-2 py-0.5 text-[10px] font-black text-slate-900 shadow">選択中</span>
          )}
          <div className="bg-black/40 px-3 py-2">
            <div className="text-white font-black text-sm leading-tight">{s.name}</div>
            <div className="text-white/70 text-[11px]">{stageDesc(s)}</div>
          </div>
        </button>
      ))}
    </div>
  );
}

// ---- わざリスト (エンジンのフレームデータを 60fps 換算で表示) ----

const toFrames = (sec: number) => Math.max(1, Math.round(sec * 60));

const NORMAL_MOVES: { label: string; kind: AttackKind }[] = [
  { label: "弱攻撃", kind: "jab" },
  { label: "ダッシュ攻撃", kind: "dash" },
  { label: "空中攻撃", kind: "air" },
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
      <td className="py-1 text-center tabular-nums">{toFrames(def.startup)}</td>
      <td className="py-1 text-center tabular-nums">{toFrames(def.active)}</td>
      <td className="py-1 text-center tabular-nums">{toFrames(def.recovery)}</td>
      <td className="py-1 text-center tabular-nums">{Math.round(def.damage)}%</td>
    </tr>
  );
  return (
    <div className="text-xs text-white/80">
      <table className="w-full border-collapse">
        <thead>
          <tr className="text-white/50">
            <th className="py-1 pr-2 text-left">わざ</th>
            <th className="py-1 text-center">発生</th>
            <th className="py-1 text-center">持続</th>
            <th className="py-1 text-center">硬直</th>
            <th className="py-1 text-center">威力</th>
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
      <p className="mt-1 text-[11px] text-white/45">フレームは 60fps 換算。発生 = 攻撃が出るまでのフレーム、持続 = 判定があるフレーム、硬直 = 攻撃後のスキ。</p>
    </div>
  );
}

// ---- 操作ガイド (キーボードの配置をはっきり示す) ----

function KeyCap({ label }: { label: string }) {
  return (
    <span className="inline-block min-w-[22px] rounded-md border border-white/25 bg-white/15 px-1.5 py-0.5 text-center font-black text-white">
      {label}
    </span>
  );
}

function ControlsLegend() {
  // 1人用配置をメイン表示。2人対戦モードのときだけ分割配置になる。
  const rows: { action: string; keys: string[] }[] = [
    { action: "移動", keys: ["A", "D"] },
    { action: "ジャンプ", keys: ["Space"] },
    { action: "上 (上スマッシュ・上必殺)", keys: ["W"] },
    { action: "下 (急降下・下強 / 空中で下＋攻撃で空下)", keys: ["S"] },
    { action: "シールド", keys: ["L"] },
    { action: "攻撃 (タップで強攻撃、長押しでスマッシュため)", keys: ["J"] },
    { action: "必殺", keys: ["K"] },
    { action: "つかみ", keys: ["U"] },
    { action: "アピール", keys: ["I"] },
  ];
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2 text-[11px] text-white/50">
        <span className="w-64 shrink-0">操作 (1人用)</span>
        <span className="font-bold">キー</span>
      </div>
      {rows.map((r) => (
        <div key={r.action} className="flex items-center gap-2 text-xs">
          <span className="w-64 shrink-0 text-white/75">{r.action}</span>
          <span className="flex items-center gap-1">
            {r.keys.map((k) => <KeyCap key={k} label={k} />)}
          </span>
        </div>
      ))}
      <p className="text-[11px] text-white/45 pt-1">左手 WASD で移動、Space でジャンプ、右手 J/K/L/U/I でアクション。W を押しながら J/K で上強・上スマッシュ・上必殺。シールドを押した瞬間の方向で回避。シールド中に攻撃でつかみ。がけ際では自動でがけつかまり。</p>
      <p className="text-[11px] text-white/45">2人対戦を選ぶと 1P は A/D/W/E/S/F/G/R/T (シールドは左Shift)、2P は矢印キー (シールドは Enter) の分割配置になります。</p>
    </div>
  );
}

export default function FighterGame() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const matchRef = useRef<MatchState>(createMatch({ stageId: STAGES[0].id }));
  const keysRef = useRef<Set<string>>(new Set());
  const touchRef = useRef<FighterInput>({ ...EMPTY_INPUT });
  const rafRef = useRef<number | null>(null);
  const lastRef = useRef(0);
  const lastHudRef = useRef(0);
  const tRef = useRef(0);
  const reportedRef = useRef(false);
  const cpuLevelRef = useRef(5);
  const modeRef = useRef<Mode>("cpu");
  const pausedRef = useRef(false);
  const phaseRef = useRef<Phase>("select");
  const popRef = useRef<{ x: number; y: number; text: string; life: number; big: boolean; color?: string }[]>([]);
  const sparkRef = useRef<{ x: number; y: number; life: number; max: number; big: boolean }[]>([]);
  // KO スプラッシュ・衝撃波・画面フラッシュ (演出用。エンジンには触らない)。
  const koSplashRef = useRef<{ x: number; y: number; life: number; max: number; final: boolean; text: string; sub?: string }[]>([]);
  const ringRef = useRef<{ x: number; y: number; life: number; max: number }[]>([]);
  const flashRef = useRef(0);
  // カメラ (本家風: 2人の中心を追い、離れるほど引く)。描画ループでなめらかに追従する。
  const camRef = useRef({ scale: 1.2, x: STAGE_W / 2, y: 340 });

  const [mode, setMode] = useState<Mode>("cpu");
  const [cpuLevelNum, setCpuLevelNum] = useState(5);
  const [stageId, setStageId] = useState(STAGES[0].id);
  const [stocks, setStocks] = useState(3);
  const [timeLimit, setTimeLimit] = useState(0);
  const [selP1, setSelP1] = useState<CharacterId>("mario");
  const [selP2, setSelP2] = useState<CharacterId>("link");
  const [phase, setPhase] = useState<Phase>("select");
  const [paused, setPaused] = useState(false);
  const [showMoves, setShowMoves] = useState(false);
  const [showMovesFight, setShowMovesFight] = useState(false);
  const [hud, setHud] = useState(() => snapshot(createMatch({ stageId: STAGES[0].id })));

  function snapshot(m: MatchState) {
    return {
      p1: { damage: Math.round(m.fighters[0].damage), stocks: m.fighters[0].stocks, charId: m.fighters[0].charId },
      p2: { damage: Math.round(m.fighters[1].damage), stocks: m.fighters[1].stocks, charId: m.fighters[1].charId },
      over: m.over,
      winner: m.winner,
      timeLeft: m.timeLimit > 0 ? Math.max(0, m.timeLimit - m.fightTime) : null,
      suddenDeath: m.suddenDeath,
    };
  }

  const reset = useCallback(() => {
    const p1 = getCharacter(selP1);
    const p2 = getCharacter(selP2);
    matchRef.current = createMatch({
      stageId,
      p1Name: p1.name,
      p2Name: modeRef.current === "cpu" ? `CPU・${p2.name}` : p2.name,
      stocks,
      p1Char: selP1,
      p2Char: selP2,
      timeLimit,
    });
    reportedRef.current = false;
    popRef.current = [];
    sparkRef.current = [];
    koSplashRef.current = [];
    ringRef.current = [];
    flashRef.current = 0;
    camRef.current = { scale: 1.2, x: STAGE_W / 2, y: 340 };
    setHud(snapshot(matchRef.current));
    setPhase("fight");
    phaseRef.current = "fight";
  }, [selP1, selP2, stageId, stocks, timeLimit]);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  useEffect(() => {
    cpuLevelRef.current = cpuLevelNum;
  }, [cpuLevelNum]);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  // キーボード入力
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      const all = [...Object.values(SOLO_KEYS), ...Object.values(P1_KEYS), ...Object.values(P2_KEYS)];
      if (all.includes(e.code)) e.preventDefault();
      keysRef.current.add(e.code);
    };
    const up = (e: KeyboardEvent) => keysRef.current.delete(e.code);
    const blur = () => keysRef.current.clear();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  const readInputs = useCallback((): [FighterInput, FighterInput] => {
    const keys = keysRef.current;
    const t = touchRef.current;
    // 1人用 (CPU対戦) は SOLO_KEYS、2人対戦のときだけ P1_KEYS を使う。
    const KM = modeRef.current === "two" ? P1_KEYS : SOLO_KEYS;
    const p1: FighterInput = {
      left: keys.has(KM.left) || t.left,
      right: keys.has(KM.right) || t.right,
      jump: keys.has(KM.jump) || t.jump,
      up: keys.has(KM.up) || t.up,
      attack: keys.has(KM.attack) || t.attack,
      special: keys.has(KM.special) || t.special,
      grab: keys.has(KM.grab) || t.grab,
      taunt: keys.has(KM.taunt) || t.taunt,
      down: keys.has(KM.down) || t.down,
      shield: keys.has(KM.shield) || t.shield,
    };
    const m = matchRef.current;
    const p2: FighterInput =
      modeRef.current === "two"
        ? {
            left: keys.has(P2_KEYS.left),
            right: keys.has(P2_KEYS.right),
            jump: keys.has(P2_KEYS.jump),
            up: keys.has(P2_KEYS.up),
            attack: keys.has(P2_KEYS.attack),
            special: keys.has(P2_KEYS.special),
            grab: keys.has(P2_KEYS.grab),
            taunt: keys.has(P2_KEYS.taunt),
            down: keys.has(P2_KEYS.down),
            shield: keys.has(P2_KEYS.shield),
          }
        : cpuInputByLevel(m, m.fighters[1], cpuLevelRef.current, tRef.current);
    return [p1, p2];
  }, []);

  // メインループ
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
    canvas.width = STAGE_W * dpr;
    canvas.height = STAGE_H * dpr;
    ctx.scale(dpr, dpr);

    const drawBigText = (text: string, sub?: string, scale = 1) => {
      ctx.save();
      ctx.translate(STAGE_W / 2, STAGE_H / 2);
      ctx.scale(scale, scale);
      ctx.translate(-STAGE_W / 2, -STAGE_H / 2);
      ctx.textAlign = "center";
      ctx.font = "900 120px system-ui, sans-serif";
      ctx.lineWidth = 12;
      ctx.strokeStyle = "rgba(0,0,0,0.7)";
      ctx.strokeText(text, STAGE_W / 2, STAGE_H / 2 + 20);
      const g = ctx.createLinearGradient(0, STAGE_H / 2 - 80, 0, STAGE_H / 2 + 40);
      g.addColorStop(0, "#ffffff");
      g.addColorStop(1, "#ffd60a");
      ctx.fillStyle = g;
      ctx.fillText(text, STAGE_W / 2, STAGE_H / 2 + 20);
      if (sub) {
        ctx.font = "700 28px system-ui, sans-serif";
        ctx.fillStyle = "rgba(255,255,255,0.9)";
        ctx.fillText(sub, STAGE_W / 2, STAGE_H / 2 + 70);
      }
      ctx.restore();
    };

    // KO スプラッシュと衝撃波リングを描く (カメラ座標系の中で呼ぶ)。
    const drawFx = () => {
      ringRef.current = ringRef.current.filter((r) => r.life > 0);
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
      koSplashRef.current = koSplashRef.current.filter((s) => s.life > 0);
      for (const s of koSplashRef.current) {
        s.life -= 1;
        const p = 1 - s.life / s.max;
        const pop = p < 0.18 ? 0.55 + (p / 0.18) * 0.75 : 1.3 - 0.3 * ((p - 0.18) / 0.82);
        const alpha = p > 0.7 ? Math.max(0, 1 - (p - 0.7) / 0.3) : 1;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(s.x, s.y);
        ctx.scale(pop, pop);
        ctx.textAlign = "center";
        ctx.font = `900 ${s.final ? 170 : 130}px system-ui, sans-serif`;
        ctx.lineWidth = 16;
        ctx.strokeStyle = "rgba(0,0,0,0.75)";
        ctx.strokeText(s.text, 0, 0);
        const g = ctx.createLinearGradient(0, -90, 0, 40);
        g.addColorStop(0, "#ffffff");
        g.addColorStop(0.55, "#ffd60a");
        g.addColorStop(1, "#ff2e63");
        ctx.fillStyle = g;
        ctx.fillText(s.text, 0, 0);
        if (s.sub) {
          ctx.font = "700 40px system-ui, sans-serif";
          ctx.lineWidth = 8;
          ctx.strokeText(s.sub, 0, 66);
          ctx.fillStyle = "#ffffff";
          ctx.fillText(s.sub, 0, 66);
        }
        ctx.restore();
        // スプラッシュと一緒に広がる衝撃波
        ctx.save();
        ctx.globalAlpha = alpha * (1 - p) * 0.9;
        ctx.strokeStyle = "#ffd60a";
        ctx.lineWidth = 10 * (1 - p) + 2;
        ctx.beginPath();
        ctx.arc(s.x, s.y, 30 + p * 300, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    };

    const render = () => {
      const m = matchRef.current;
      ctx.clearRect(0, 0, STAGE_W, STAGE_H);
      // カメラ: 2人の中心を追い、離れるほど引く (本家風)。KO ズームと合成する。
      const f0 = m.fighters[0];
      const f1 = m.fighters[1];
      const mx = (f0.x + f0.w / 2 + f1.x + f1.w / 2) / 2;
      const my = (f0.y + f0.h / 2 + f1.y + f1.h / 2) / 2;
      const dist = Math.hypot(f0.x - f1.x, (f0.y - f1.y) * 0.7);
      const cam = camRef.current;
      // 見やすく: 寄り気味に (近づいたときはさらに大きく)。
      const targetScale = Math.min(1.45, Math.max(0.95, 1.38 - dist * 0.0004));
      cam.scale += (targetScale - cam.scale) * 0.08;
      cam.x += (Math.min(960, Math.max(320, mx)) - cam.x) * 0.1;
      cam.y += (Math.min(460, Math.max(280, my)) - cam.y) * 0.1;
      ctx.save();
      const kz = m.koZoom;
      let scale = cam.scale;
      let cx = cam.x;
      let cy = cam.y;
      if (kz && kz.t > 0) {
        const w = Math.min(1, kz.t);
        // 決着 KO (finishing 中) はさらに大きくズームする。
        scale *= 1 + (m.finishing > 0 ? 0.38 : 0.22) * w;
        cx += (kz.x - cx) * w;
        cy += (kz.y - cy) * w;
      }
      ctx.translate(STAGE_W / 2, STAGE_H / 2);
      ctx.scale(scale, scale);
      ctx.translate(-cx, -cy);
      drawStage(ctx, m.stageId, m.time, m.shake, m.platforms);
      m.shake = Math.max(0, m.shake - 0.08);
      drawProjectiles(ctx, m);
      m.fighters.forEach((f, i) => drawFighter(ctx, f, m.time, PLAYER_COLORS[i]));

      // ダメージ数字・ヒット火花
      popRef.current = popRef.current.filter((p) => p.life > 0);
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
      sparkRef.current = sparkRef.current.filter((s) => s.life > 0);
      for (const s of sparkRef.current) {
        s.life -= 1;
        const prog = 1 - s.life / s.max;
        ctx.save();
        ctx.globalAlpha = Math.max(0, s.life / s.max);
        ctx.strokeStyle = s.big ? "#ffd60a" : "#ffffff";
        ctx.lineWidth = s.big ? 8 : 4;
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          const r0 = 8 + prog * 14;
          const r1 = (s.big ? 56 : 36) + prog * 20;
          ctx.beginPath();
          ctx.moveTo(s.x + Math.cos(a) * r0, s.y + Math.sin(a) * r0);
          ctx.lineTo(s.x + Math.cos(a) * r1, s.y + Math.sin(a) * r1);
          ctx.stroke();
        }
        ctx.fillStyle = "#ffffff";
        circle(ctx, s.x, s.y, s.big ? 16 : 10);
        ctx.restore();
      }
      drawFx();
      ctx.restore();

      // 画面フラッシュ (KO・強ヒット時の白い閃光。画面固定)。
      if (flashRef.current > 0.02) {
        const a = flashRef.current * 0.5;
        const g = ctx.createRadialGradient(STAGE_W / 2, STAGE_H / 2, 80, STAGE_W / 2, STAGE_H / 2, 900);
        g.addColorStop(0, `rgba(255,255,255,${a})`);
        g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, STAGE_W, STAGE_H);
        flashRef.current *= 0.86;
      }

      // カウントダウン / GO! / サドンデス (画面固定)。数字は出た瞬間に大きく、落ち着くポップ演出。
      if (m.countdown > 0) {
        const n = m.countdown > 2.2 ? "3" : m.countdown > 1.2 ? "2" : "1";
        const winStart = n === "3" ? 3.2 : n === "2" ? 2.2 : 1.2;
        const p = Math.min(1, Math.max(0, (winStart - m.countdown) / 1.0));
        drawBigText(n, undefined, 1 + 0.55 * Math.pow(1 - p, 2));
      } else if (m.goTimer > 0) {
        drawBigText("GO!", undefined, 1 + 0.35 * Math.min(1, m.goTimer));
      }
      if (m.suddenDeath && !m.over) {
        ctx.save();
        ctx.strokeStyle = "rgba(255,46,99,0.75)";
        ctx.lineWidth = 14;
        ctx.strokeRect(7, 7, STAGE_W - 14, STAGE_H - 14);
        ctx.fillStyle = "#ff2e63";
        ctx.font = "900 44px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.lineWidth = 8;
        ctx.strokeStyle = "rgba(0,0,0,0.7)";
        ctx.strokeText("サドンデス！", STAGE_W / 2, 90);
        ctx.fillText("サドンデス！", STAGE_W / 2, 90);
        ctx.restore();
      }
    };

    const loop = (now: number) => {
      rafRef.current = requestAnimationFrame(loop);
      const last = lastRef.current || now;
      const dt = now - last;
      lastRef.current = now;
      tRef.current += dt / 1000;
      const m = matchRef.current;
      if (phaseRef.current === "fight" && !m.over && !pausedRef.current) {
        const inputs = readInputs();
        stepMatch(m, dt, inputs);
        const ev = drainEvents(m);
        for (const h of ev.hits) {
          if (h.parry) {
            // パリィ成立 (ダメージ 0): 水色の「パリィ！」+ リング + フラッシュ。
            popRef.current.push({ x: h.x, y: h.y - 30, text: "パリィ！", life: 60, big: true, color: "#67e8f9" });
            ringRef.current.push({ x: h.x, y: h.y, life: 26, max: 26 });
            flashRef.current = Math.max(flashRef.current, 0.5);
          } else {
            popRef.current.push({ x: h.x, y: h.y - 10, text: `${h.damage}%`, life: 60, big: h.heavy });
            sparkRef.current.push({ x: h.x, y: h.y, life: 30, max: 30, big: h.heavy });
            if (h.heavy) {
              ringRef.current.push({ x: h.x, y: h.y, life: 26, max: 26 });
              flashRef.current = Math.max(flashRef.current, 0.35);
            }
          }
        }
        for (const k of ev.kos) {
          const loser = m.fighters[k.fighter - 1];
          koSplashRef.current.push({
            x: k.x, y: k.y, text: "K.O.!", sub: loser ? loser.name : undefined,
            life: 75, max: 75, final: loser ? loser.stocks === 0 : false,
          });
          sparkRef.current.push({ x: k.x, y: k.y, life: 44, max: 44, big: true });
          flashRef.current = 1;
        }
        for (const b of ev.breaks) {
          popRef.current.push({ x: b.x, y: b.y - 20, text: "シールドブレイク！", life: 80, big: true });
          sparkRef.current.push({ x: b.x, y: b.y, life: 44, max: 44, big: true });
          ringRef.current.push({ x: b.x, y: b.y, life: 30, max: 30 });
          flashRef.current = Math.max(flashRef.current, 0.45);
        }
        if (m.over && !reportedRef.current) {
          reportedRef.current = true;
          setPhase("result");
          phaseRef.current = "result";
          setHud(snapshot(m));
          const humanWon = modeRef.current === "cpu" ? m.winner === 1 : false;
          if (modeRef.current === "cpu") {
            reportGameResult("fighter", humanWon ? "win" : "lose", {
              cpuHard: humanWon && cpuLevelRef.current >= 8,
              record: { key: "fighter:best_damage", value: Math.round(m.fighters[0].dealt) },
            });
          }
        }
      }
      render();
      // HUD は 10fps 程度で十分 (React 再描画を抑える)
      if (tRef.current - lastHudRef.current > 0.1) {
        lastHudRef.current = tRef.current;
        setHud((prev) => {
          const s = snapshot(matchRef.current);
          if (
            prev.p1.damage === s.p1.damage && prev.p2.damage === s.p2.damage &&
            prev.p1.stocks === s.p1.stocks && prev.p2.stocks === s.p2.stocks &&
            prev.over === s.over && prev.timeLeft === s.timeLeft && prev.suddenDeath === s.suddenDeath
          ) {
            return prev;
          }
          return s;
        });
      }
    };
    rafRef.current = requestAnimationFrame(loop);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      lastRef.current = 0;
    };
  }, [readInputs]);

  const start = () => {
    reset();
    setPaused(false);
  };

  const arena = useMemo(() => getStage(stageId), [stageId]);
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

  const charCell = (ch: (typeof CHARACTER_LIST)[number], selected: boolean, onPick: () => void) => (
    <button
      key={ch.id}
      type="button"
      onClick={onPick}
      className={`rounded-2xl p-2 flex flex-col items-center gap-1 ring-2 transition active:scale-95 ${
        selected ? "bg-white text-slate-900 ring-4 ring-yellow-300 scale-105 shadow-[0_0_28px_rgba(255,214,10,0.5)]" : "bg-white/10 text-white/85 ring-transparent hover:bg-white/20 hover:scale-[1.03]"
      }`}
    >
      <PortraitCanvas charId={ch.id} size={64} />
      <span className="text-xs font-black leading-none">{ch.name}</span>
      {selected && <span className="rounded-full bg-yellow-300 px-2 py-0.5 text-[10px] font-black text-slate-900">選択中</span>}
      <span className="text-[10px] opacity-70 leading-none">
        重さ {Math.round((ch.weight / 127) * 5)} ・ 速さ {Math.round(ch.walkSpeed * 5)}
      </span>
    </button>
  );

  return (
    <div className="space-y-3 select-none">
      <style>{`
@keyframes fg-dmg-pop { 0% { transform: scale(1.6); } 55% { transform: scale(0.92); } 100% { transform: scale(1); } }
@keyframes fg-game-in { 0% { transform: scale(0.35) rotate(-6deg); opacity: 0; } 55% { transform: scale(1.18) rotate(2deg); opacity: 1; } 100% { transform: scale(1) rotate(0deg); opacity: 1; } }
@keyframes fg-fade-up { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
@keyframes fg-cd-pop { 0% { transform: scale(1.7); opacity: 0.5; } 30% { transform: scale(1); opacity: 1; } 100% { transform: scale(0.94); opacity: 1; } }
@keyframes fg-start-glow { 0%, 100% { box-shadow: 0 0 22px rgba(255,214,10,0.35); } 50% { box-shadow: 0 0 36px rgba(255,214,10,0.65); } }
.fg-dmg-pop { display: inline-block; animation: fg-dmg-pop 0.35s ease-out; }
.fg-game-in { animation: fg-game-in 0.55s cubic-bezier(0.2, 1.4, 0.4, 1) both; }
.fg-fade-up { animation: fg-fade-up 0.4s ease-out both; }
.fg-cd-pop { display: inline-block; animation: fg-cd-pop 0.9s ease-out both; }
.fg-start-glow { animation: fg-start-glow 1.8s ease-in-out infinite; }
`}</style>
      {phase === "select" && (
        <div className="game-shell rounded-3xl ring-1 ring-white/15 p-4 space-y-4 fg-fade-up">
          <div className="text-center">
            <div className="text-white font-black text-2xl tracking-wide">スマッシュ対戦</div>
            <p className="text-white/60 text-xs mt-1">キャラクターとステージを選んでたたかおう。ダメージ % が高いほど、ふっとびが大きくなる。</p>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-2">
              <div className="text-white/90 font-bold text-sm">1P キャラクター</div>
              <div className="grid grid-cols-3 gap-2">
                {CHARACTER_LIST.map((ch) => charCell(ch, selP1 === ch.id, () => setSelP1(ch.id)))}
              </div>
              <div className="game-chip rounded-2xl p-3 text-xs text-white/80 space-y-1">
                <div className="font-bold text-white">{selChar1.name} <span className="opacity-60 font-normal">{selChar1.nameEn}</span></div>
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
              </div>
            </div>
            <div className="space-y-2">
              <div className="text-white/90 font-bold text-sm">{mode === "cpu" ? "CPU キャラクター" : "2P キャラクター"}</div>
              <div className="grid grid-cols-3 gap-2">
                {CHARACTER_LIST.map((ch) => charCell(ch, selP2 === ch.id, () => setSelP2(ch.id)))}
              </div>
              <div className="game-chip rounded-2xl p-3 text-xs text-white/80 space-y-1">
                <div className="font-bold text-white">{selChar2.name} <span className="opacity-60 font-normal">{selChar2.nameEn}</span></div>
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
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-white/90 font-bold text-sm">ステージ</div>
            <StageSelectGrid stageId={stageId} onSelect={setStageId} />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="game-chip rounded-2xl p-3 text-xs space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-white/60">人数</span>
                {(["cpu", "two"] as Mode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMode(m)}
                    className={`px-2.5 py-1 rounded-full font-bold ${mode === m ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}
                  >
                    {m === "cpu" ? "CPU対戦" : "2人対戦"}
                  </button>
                ))}
              </div>
              {mode === "two" && <p className="text-[11px] text-white/50">2人対戦では 1P は左半分 (A/D/W/E/S/F/G/R/T・シールドは左Shift)、2P は矢印キー (シールドは Enter) の分割配置になります。</p>}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-white/60">CPU Lv.</span>
                <input
                  type="range"
                  min={1}
                  max={9}
                  step={1}
                  value={cpuLevelNum}
                  disabled={mode !== "cpu"}
                  onChange={(e) => setCpuLevelNum(Number(e.target.value))}
                  className="w-28 accent-yellow-300 disabled:opacity-40"
                  aria-label="CPUレベル"
                />
                <span className="font-bold text-white">Lv.{cpuLevelNum} {cpuNumberLabel(cpuLevelNum)}</span>
                {[1, 5, 9].map((n) => (
                  <button
                    key={n}
                    type="button"
                    disabled={mode !== "cpu"}
                    onClick={() => setCpuLevelNum(n)}
                    className={`px-2 py-1 rounded-full font-bold disabled:opacity-40 ${cpuLevelNum === n ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}
                  >
                    {n === 1 ? "よわい" : n === 5 ? "ふつう" : "つよい"}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-white/60">ストック</span>
                {[1, 2, 3, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setStocks(n)}
                    className={`px-2.5 py-1 rounded-full font-bold ${stocks === n ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}
                  >
                    {n}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-white/60">制限時間</span>
                {[
                  { v: 0, label: "なし" },
                  { v: 120, label: "2分" },
                  { v: 180, label: "3分" },
                  { v: 300, label: "5分" },
                ].map((o) => (
                  <button
                    key={o.v}
                    type="button"
                    onClick={() => setTimeLimit(o.v)}
                    className={`px-2.5 py-1 rounded-full font-bold ${timeLimit === o.v ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="game-chip rounded-2xl p-3 text-xs space-y-2">
              <div className="font-bold text-white/90">操作</div>
              <ControlsLegend />
              <button
                type="button"
                onClick={() => setShowMoves((v) => !v)}
                className="mt-1 rounded-full bg-white/10 px-3 py-1 font-bold text-white/85 hover:bg-white/20"
              >
                {showMoves ? "わざリストを閉じる" : "わざリストを見る (発生フレーム付き)"}
              </button>
              {showMoves && (
                <div className="grid gap-3 md:grid-cols-2 pt-1">
                  <div>
                    <div className="font-bold text-white mb-1">{selChar1.name} のわざ</div>
                    <MoveList charId={selP1} />
                  </div>
                  <div>
                    <div className="font-bold text-white mb-1">{selChar2.name} のわざ</div>
                    <MoveList charId={selP2} />
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="text-center">
            <button type="button" onClick={start} className="game-btn-primary fg-start-glow px-8 py-3 rounded-xl font-black text-base transition-transform hover:scale-105 active:scale-95">
              たたかう！
            </button>
            <div className="text-white/40 text-[11px] mt-2">ステージ: {arena.name}</div>
          </div>
        </div>
      )}

      <div className={phase === "select" ? "hidden" : ""}>
        {/* HUD */}
        <div className="flex items-stretch gap-2">
          {[
            { label: mode === "cpu" ? "あなた" : "P1", data: hud.p1, color: "#7c5cff" },
            { label: mode === "cpu" ? "CPU" : "P2", data: hud.p2, color: "#ff5c8a" },
          ].map((s, i) => (
            <div key={i} className="game-chip rounded-2xl px-3 py-2 flex-1 min-w-0" style={{ boxShadow: `inset 0 0 0 2px ${s.color}` }}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold truncate">
                  {s.label} ・ {getCharacter(s.data.charId).name}
                </span>
                <span className="text-sm tabular-nums">
                  {"★".repeat(Math.max(0, s.data.stocks))}
                  <span className="opacity-25">{"☆".repeat(Math.max(0, stocks - s.data.stocks))}</span>
                </span>
              </div>
              <div className="text-4xl font-black tabular-nums leading-tight" style={{ color: damageColor(s.data.damage) }}>
                <span key={s.data.damage} className="fg-dmg-pop">{s.data.damage}</span>
                <span className="text-sm font-bold opacity-70">%</span>
              </div>
              <div className="h-2 rounded-full mt-1 overflow-hidden bg-black/30">
                <div
                  className="h-full rounded-full transition-all"
                  style={{ width: `${Math.min(100, s.data.damage / 2)}%`, background: s.color }}
                />
              </div>
            </div>
          ))}
          <div className="game-chip rounded-2xl px-3 py-2 flex flex-col items-center justify-center min-w-[76px]">
            <span className="text-[10px] text-white/60 font-bold">{hud.suddenDeath ? "サドンデス" : "タイマー"}</span>
            <span className={`text-2xl font-black tabular-nums ${hud.suddenDeath ? "text-rose-400" : hud.timeLeft != null && hud.timeLeft <= 10 ? "text-rose-400 animate-pulse" : ""}`}>
              {hud.suddenDeath ? "SD" : hud.timeLeft == null ? "∞" : fmtTime(hud.timeLeft)}
            </span>
          </div>
        </div>

        {/* キャンバス */}
        <div className="relative rounded-3xl overflow-hidden game-shell ring-1 ring-white/15 mt-3">
          <canvas ref={canvasRef} className="block w-full h-auto" style={{ aspectRatio: "16 / 9" }} />

          {/* タッチ操作 (キャンバス上のオーバーレイ: 左下が移動、右下がアクション。半透明でゲームが見える) */}
          {phase === "fight" && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-end justify-between p-2 sm:hidden" aria-label="タッチ操作">
              {/* 左: 移動 Dパッド */}
              <div className="pointer-events-auto relative h-[200px] w-[192px]">
                <button type="button" {...touchBtn("up")} aria-label="上" className="absolute left-[64px] top-0 h-16 w-16 rounded-full border border-white/30 bg-slate-900/45 text-lg font-black text-white active:bg-slate-700/60 touch-none">↑</button>
                <button type="button" {...touchBtn("left")} aria-label="左" className="absolute left-0 top-[68px] h-16 w-16 rounded-full border border-white/30 bg-slate-900/45 text-lg font-black text-white active:bg-slate-700/60 touch-none">◀</button>
                <button type="button" {...touchBtn("right")} aria-label="右" className="absolute left-[128px] top-[68px] h-16 w-16 rounded-full border border-white/30 bg-slate-900/45 text-lg font-black text-white active:bg-slate-700/60 touch-none">▶</button>
                <button type="button" {...touchBtn("down")} aria-label="下" className="absolute left-[64px] top-[136px] h-16 w-16 rounded-full border border-white/30 bg-slate-900/45 text-lg font-black text-white active:bg-slate-700/60 touch-none">↓</button>
              </div>
              {/* 右: アクションクラスター (攻撃が一番大きい) */}
              <div className="pointer-events-auto relative h-[200px] w-[304px]">
                <button type="button" {...touchBtn("shield")} aria-label="シールド" className="absolute right-0 bottom-[128px] h-[72px] w-[72px] rounded-full border border-white/30 bg-slate-400/55 text-xs font-black text-white active:bg-slate-300/70 touch-none">シールド</button>
                <button type="button" {...touchBtn("special")} aria-label="必殺" className="absolute right-[128px] bottom-[112px] h-[72px] w-[72px] rounded-full border border-white/30 bg-red-500/60 text-sm font-black text-white active:bg-red-400/80 touch-none">必殺</button>
                <button type="button" {...touchBtn("jump")} aria-label="ジャンプ" className="absolute right-[128px] bottom-0 h-24 w-24 rounded-full border border-white/30 bg-sky-500/60 text-sm font-black text-white active:bg-sky-400/80 touch-none">ジャンプ</button>
                <button type="button" {...touchBtn("attack")} aria-label="攻撃" className="absolute right-0 bottom-0 h-28 w-28 rounded-full border-2 border-white/40 bg-emerald-500/65 text-xl font-black text-white active:bg-emerald-400/85 touch-none">攻撃</button>
                <button type="button" {...touchBtn("grab")} aria-label="つかみ" className="absolute right-[240px] bottom-0 h-16 w-16 rounded-full border border-white/30 bg-purple-500/60 text-sm font-black text-white active:bg-purple-400/80 touch-none">つかみ</button>
                <button type="button" {...touchBtn("taunt")} aria-label="アピール" className="absolute right-[240px] bottom-[80px] h-14 w-14 rounded-full border border-white/30 bg-amber-500/60 text-xs font-black text-white active:bg-amber-400/80 touch-none">アピール</button>
              </div>
            </div>
          )}

          {phase === "result" && (
            <div className="absolute inset-0 bg-black/65 backdrop-blur-sm flex flex-col items-center justify-center gap-3 p-4 text-center">
              <div className="fg-game-in text-yellow-300 font-black text-4xl tracking-widest">GAME!</div>
              <div className="fg-fade-up text-white font-black text-2xl">
                {mode === "cpu"
                  ? hud.winner === 1
                    ? `${getCharacter(hud.p1.charId).name} の勝ち！`
                    : `${getCharacter(hud.p2.charId).name} の勝ち…`
                  : `P${hud.winner} (${getCharacter(hud.winner === 1 ? hud.p1.charId : hud.p2.charId).name}) の勝ち！`}
              </div>
              <div className="text-white/70 text-xs tabular-nums">
                与ダメージ {Math.round(matchRef.current.fighters[0].dealt)}% ／ 被ダメージ {Math.round(matchRef.current.fighters[0].taken)}%
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={start} className="game-btn-primary px-5 py-2 rounded-xl font-bold text-sm">
                  もう一度
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPhase("select");
                    phaseRef.current = "select";
                  }}
                  className="game-btn-ghost px-5 py-2 rounded-xl font-bold text-sm"
                >
                  キャラ選択に戻る
                </button>
              </div>
            </div>
          )}

          {paused && phase === "fight" && (
            <div className="absolute inset-0 bg-black/55 flex items-center justify-center">
              <span className="text-white font-black text-xl tracking-widest">PAUSE</span>
            </div>
          )}
        </div>

        {/* 操作説明 & 設定 */}
        <div className="grid gap-2 sm:grid-cols-2 mt-3">
          <div className="game-chip rounded-2xl p-3 text-xs space-y-2">
            <div className="font-bold text-white/90">操作</div>
            <ControlsLegend />
            <button
              type="button"
              onClick={() => setShowMovesFight((v) => !v)}
              className="mt-1 rounded-full bg-white/10 px-3 py-1 font-bold text-white/85 hover:bg-white/20"
            >
              {showMovesFight ? "わざリストを閉じる" : "わざリストを見る"}
            </button>
            {showMovesFight && (
              <div className="pt-1">
                <div className="font-bold text-white mb-1">{getCharacter(hud.p1.charId).name} のわざ</div>
                <MoveList charId={hud.p1.charId} />
              </div>
            )}
          </div>
          <div className="game-chip rounded-2xl p-3 text-xs space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-white/60">対戦</span>
              <span className="text-white/85 font-bold">
                {getCharacter(hud.p1.charId).name} vs {getCharacter(hud.p2.charId).name}
              </span>
              <span className="text-white/50">・ {arena.name} ・ ストック {stocks}</span>
            </div>
            <div className="flex gap-2 pt-1">
              <button type="button" onClick={start} className="game-btn-primary px-3 py-1.5 rounded-lg font-bold text-xs">
                リスタート
              </button>
              <button
                type="button"
                onClick={() => setPaused((p) => !p)}
                className="game-btn-ghost px-3 py-1.5 rounded-lg font-bold text-xs"
              >
                {paused ? "再開" : "ポーズ"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setPhase("select");
                  phaseRef.current = "select";
                }}
                className="game-btn-ghost px-3 py-1.5 rounded-lg font-bold text-xs"
              >
                キャラ選択
              </button>
            </div>
          </div>
        </div>

      </div>
    </div>
  );
}
