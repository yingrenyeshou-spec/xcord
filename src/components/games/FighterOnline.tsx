// スマッシュ対戦 オンラインの UI。
// ロジックはサーバー権威: 入力だけを送り、サーバーからのスナップショット
// (30Hz) をそのまま Canvas に描画する。判定はサーバー側。
// - ロビー: 対戦を作る / コードで参加する / ?fighter=<code> で自動参加
// - 待機中: コードと招待リンク、DM での招待
// - 対戦中: キーボード (A/D 移動・Space ジャンプ・W 上・S 下・J 攻撃・K 必殺・L シールド) + タッチボタン
"use client";
import { useEffect, useRef, useState } from "react";
import { getSocket } from "@/lib/socket";
import {
  ATTACKS, STAGES, attackDefOf, damageColor, getMoveDef, getStage, hitboxCenter,
  type AttackKind, type FighterInput, type MatchState, type StageDef, type StagePlatform,
} from "@/lib/fighterEngine";
import { CHARACTER_LIST, getCharacter, type CharacterId } from "@/lib/fighterCharacters";
import {
  createMatch, getMatchId, getMySlot, isSocketConnected, joinMatch,
  leaveMatch, onEnd, onError, onStart, onState, sendInput,
  type FighterEndInfo, type FighterStartInfo,
} from "@/lib/fighterNet";

type Phase = "lobby" | "waiting" | "fight" | "result";

const STAGE_W = 1280;
const STAGE_H = 720;
const COLORS = ["#7c5cff", "#ff5c8a"];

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

function drawStage(ctx: CanvasRenderingContext2D, stageId: string, t: number, shake: number, platforms?: StagePlatform[]) {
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

function drawFighter(
  ctx: CanvasRenderingContext2D,
  f: MatchState["fighters"][number],
  color: string,
  t: number,
) {
  if (f.stocks <= 0) return;
  if (f.respawn > 0) {
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = color;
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
  // 動き: エンジンの状態からその瞬間のポーズを決める (FighterGame と同一ロジック)。
  const anim = computeFighterAnim(f, t);
  // 見やすく描くための拡大サイズ (表示のみ。判定は f.w/f.h のまま)。
  const dw = f.w * 1.25;
  const dh = f.h * 1.25;
  const dx = cx - dw / 2;
  const dy = cy - dh / 2;
  // anim の単位はキャラ座標 (身長 66)。表示サイズへの換算。
  const u = dh / 66;
  const charColor = getCharacter(f.charId).colors.main;
  if (f.grounded) {
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.beginPath();
    ctx.ellipse(cx, cy + dh / 2 + 4, dw * 0.55, 8, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // 動きの変換: 前傾・呼吸・スカッシュ&ストレッチ・しゃがみを体全体に掛ける。
  // 回転と伸縮の中心は体の中心 (bob 分だけ上下する)。
  ctx.save();
  ctx.translate(cx, cy + anim.bobY * u);
  ctx.rotate(anim.lean + anim.tumble);
  ctx.scale(anim.scaleX * (1 + 0.07 * anim.crouch), anim.scaleY * (1 - 0.14 * anim.crouch));
  ctx.translate(-cx, -cy);
  // 見やすく: キャラ色で体を描き、1.25 倍に大きくする。ドロップシャドウ付き。
  const bodyGrad = ctx.createLinearGradient(dx, dy, dx + dw, dy + dh);
  bodyGrad.addColorStop(0, charColor);
  bodyGrad.addColorStop(1, "#ffffff");
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.65)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 5;
  ctx.fillStyle = f.flashing > 0 ? "#ffffff" : bodyGrad;
  ctx.beginPath();
  const r = 20;
  ctx.moveTo(dx + r, dy);
  ctx.lineTo(dx + dw - r, dy);
  ctx.quadraticCurveTo(dx + dw, dy, dx + dw, dy + r);
  ctx.lineTo(dx + dw, dy + dh - r);
  ctx.quadraticCurveTo(dx + dw, dy + dh, dx + dw - r, dy + dh);
  ctx.lineTo(dx + r, dy + dh);
  ctx.quadraticCurveTo(dx, dy + dh, dx, dy + dh - r);
  ctx.lineTo(dx, dy + r);
  ctx.quadraticCurveTo(dx, dy, dx + r, dy);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  // 足: 腰から足先へ。歩行で交互に前後・持ち上がり、ジャンプでたたむ。
  const hipF = { x: cx + f.facing * dw * 0.16, y: cy + dh * 0.28 };
  const footF = { x: cx + f.facing * (dw * 0.2 + anim.legFwdX * u), y: cy + dh * 0.56 - anim.legFwdLift * u };
  const hipB = { x: cx - f.facing * dw * 0.16, y: cy + dh * 0.28 };
  const footB = { x: cx - f.facing * (dw * 0.2 - anim.legBackX * u), y: cy + dh * 0.56 - anim.legBackLift * u };
  ctx.save();
  ctx.strokeStyle = "#141226";
  ctx.lineWidth = 9;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(hipB.x, hipB.y);
  ctx.lineTo(footB.x, footB.y);
  ctx.moveTo(hipF.x, hipF.y);
  ctx.lineTo(footF.x, footF.y);
  ctx.stroke();
  ctx.restore();
  // 体の輪郭 (暗い縁取り) + プレイヤー色リング。
  ctx.save();
  ctx.lineWidth = 5;
  ctx.strokeStyle = "rgba(0,0,0,0.5)";
  ctx.beginPath();
  ctx.ellipse(cx, cy, dw * 0.62, dh * 0.58, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = color;
  ctx.globalAlpha = 0.9;
  ctx.beginPath();
  ctx.ellipse(cx, cy, dw * 0.62 + 5, dh * 0.58 + 5, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
  // 向きマーカー (体の前側の小さな三角。名前ラベルが頭上にあるため横に置く)。
  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = "rgba(0,0,0,0.6)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  const triX = cx + f.facing * (dw * 0.62 + 12);
  ctx.moveTo(triX + f.facing * 9, cy);
  ctx.lineTo(triX - f.facing * 6, cy - 6);
  ctx.lineTo(triX - f.facing * 6, cy + 6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  // 目: 気絶はバツ目、被弾直後はつぶり目。
  const eyeY = dy + dh * 0.34;
  if (f.shieldBreak > 0) {
    ctx.save();
    ctx.strokeStyle = "#141226";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    for (let i = 0; i < 2; i++) {
      const ex = cx + f.facing * (4 + i * 12);
      ctx.beginPath();
      ctx.moveTo(ex - 4, eyeY - 4); ctx.lineTo(ex + 4, eyeY + 4);
      ctx.moveTo(ex + 4, eyeY - 4); ctx.lineTo(ex - 4, eyeY + 4);
      ctx.stroke();
    }
    ctx.restore();
  } else if (f.flashing > 0) {
    ctx.save();
    ctx.strokeStyle = "#141226";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    for (let i = 0; i < 2; i++) {
      const ex = cx + f.facing * (4 + i * 12);
      ctx.beginPath();
      ctx.moveTo(ex - 4, eyeY); ctx.lineTo(ex + 4, eyeY);
      ctx.stroke();
    }
    ctx.restore();
  } else {
    ctx.fillStyle = "#141226";
    for (let i = 0; i < 2; i++) {
      ctx.beginPath();
      ctx.arc(cx + f.facing * (4 + i * 12), eyeY, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // 腕: 肩から手へ。攻撃は前に伸ばし、上攻撃・がけ・アピールは上に上げる。
  const shoulderF = { x: cx + f.facing * dw * 0.35, y: cy - dh * 0.05 };
  const handF = {
    x: cx + f.facing * (dw * 0.62 + anim.armReach * 20 * u),
    y: cy + dh * 0.02 - anim.armUp * 14 * u,
  };
  const shoulderB = { x: cx - f.facing * dw * 0.35, y: cy - dh * 0.05 };
  const handB = {
    x: cx - f.facing * (dw * 0.62 - anim.armBackReach * 20 * u),
    y: cy + dh * 0.02 - anim.armUp * 6 * u,
  };
  ctx.save();
  ctx.strokeStyle = charColor;
  ctx.lineWidth = 8;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(shoulderB.x, shoulderB.y);
  ctx.lineTo(handB.x, handB.y);
  ctx.moveTo(shoulderF.x, shoulderF.y);
  ctx.lineTo(handF.x, handF.y);
  ctx.stroke();
  ctx.fillStyle = charColor;
  ctx.beginPath();
  ctx.arc(handB.x, handB.y, 5, 0, Math.PI * 2);
  ctx.arc(handF.x, handF.y, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.restore(); // 動きの変換ここまで
  if (f.attack) {
    const def = ATTACKS[f.attack.kind];
    const hb = hitboxCenter(f, def);
    const inActive = f.attack.t >= def.startup && f.attack.t <= def.startup + def.active;
    const prog = Math.min(1, f.attack.t / (def.startup + def.active + def.recovery));
    ctx.save();
    ctx.globalAlpha = inActive ? 0.9 : 0.35;
    ctx.strokeStyle = f.attack.kind === "special" ? "#ffd60a" : inActive ? "#ffffff" : "rgba(255,255,255,0.5)";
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
  // シールドバブル (残量で小さくなる。FighterGame と同じ)
  if (f.shielding) {
    ctx.save();
    ctx.globalAlpha = 0.25 + (f.shield / 100) * 0.25;
    ctx.fillStyle = "#67e8f9";
    ctx.beginPath();
    ctx.ellipse(cx, cy, dw * 0.85 * (0.6 + (f.shield / 100) * 0.4), dh * 0.62 * (0.55 + (f.shield / 100) * 0.25), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // シールドブレイクの星 (頭上で回る。anim.stars で駆動)
  if (anim.stars > 0) {
    ctx.save();
    ctx.globalAlpha = anim.stars;
    ctx.fillStyle = "#ffd60a";
    for (let i = 0; i < 3; i++) {
      const a = t * 6 + (i * Math.PI * 2) / 3;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * 30, f.y - 6 + Math.sin(a) * 8, 4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  ctx.restore();
}

function formatTime(sec: number) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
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
      {rows.map((r) => (
        <div key={r.action} className="flex items-center gap-2 text-xs">
          <span className="w-64 shrink-0 text-white/75">{r.action}</span>
          <span className="flex items-center gap-1">
            {r.keys.map((k) => <KeyCap key={k} label={k} />)}
          </span>
        </div>
      ))}
      <p className="text-[11px] text-white/45 pt-1">左手 WASD で移動、Space でジャンプ、右手 J/K/L/U/I でアクション。W を押しながら J/K で上強・上スマッシュ・上必殺。シールドを押した瞬間の方向で回避。シールド中に攻撃でつかみ。がけ際では自動でがけつかまり。</p>
    </div>
  );
}

export default function FighterOnline() {
  const [phase, setPhase] = useState<Phase>("lobby");
  const [connected, setConnected] = useState(() => isSocketConnected());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [matchCode, setMatchCode] = useState("");
  const [matchUrl, setMatchUrl] = useState("");
  const [stageId, setStageId] = useState<string>(STAGES[0].id);
  const [charId, setCharId] = useState<CharacterId>("mario");
  const [countdownNum, setCountdownNum] = useState<string | null>(null);
  const [goFlash, setGoFlash] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [mySlot, setMySlot] = useState<number | null>(null);
  const [opponentName, setOpponentName] = useState("");
  const [endInfo, setEndInfo] = useState<FighterEndInfo | null>(null);
  const [copied, setCopied] = useState(false);
  const [showMoves, setShowMoves] = useState(false);
  const [showMovesFight, setShowMovesFight] = useState(false);
  const [hud, setHud] = useState<{ p1: { name: string; damage: number; stocks: number }; p2: { name: string; damage: number; stocks: number }; time: number; over: boolean } | null>(null);
  // DM 招待
  const [inviteQuery, setInviteQuery] = useState("");
  const [inviteResults, setInviteResults] = useState<SearchedUser[]>([]);
  const [inviteSent, setInviteSent] = useState<string | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<MatchState | null>(null);
  const keysRef = useRef<Set<string>>(new Set());
  const edgeRef = useRef<Set<string>>(new Set());
  const touchRef = useRef<{ left: boolean; right: boolean; jump: boolean; attack: boolean; shield: boolean; up: boolean; down: boolean; special: boolean; grab: boolean; taunt: boolean }>({ left: false, right: false, jump: false, attack: false, shield: false, up: false, down: false, special: false, grab: false, taunt: false });
  // カメラ (本家風: 2人の中心を追い、離れるほど引く)。描画ループでなめらかに追従する。
  const camRef = useRef({ scale: 1.2, x: STAGE_W / 2, y: 340 });
  // ヒット表示 (オンラインはヒットイベントがないためダメージ変化から作る)。
  const popRef = useRef<{ x: number; y: number; text: string; life: number; big: boolean }[]>([]);
  const sparkRef = useRef<{ x: number; y: number; life: number; max: number; big: boolean }[]>([]);
  const prevDamageRef = useRef<[number, number]>([0, 0]);
  // KO 演出 (ストック変化から作る)。maxStocks は失った分を ○ で出すため。
  const koSplashRef = useRef<{ x: number; y: number; life: number; max: number; final: boolean; text: string; sub?: string }[]>([]);
  const ringRef = useRef<{ x: number; y: number; life: number; max: number }[]>([]);
  const flashRef = useRef(0);
  const prevStocksRef = useRef<[number, number]>([3, 3]);
  const maxStocksRef = useRef(3);
  const stocksInitRef = useRef(false);
  const autoJoinedRef = useRef(false);
  const phaseRef = useRef<Phase>("lobby");
  phaseRef.current = phase;

  const resetToLobby = () => {
    leaveMatch();
    setPhase("lobby");
    setMatchCode("");
    setMatchUrl("");
    setMySlot(null);
    setOpponentName("");
    setEndInfo(null);
    setError(null);
    setHud(null);
    setCountdownNum(null);
    setGoFlash(false);
    stateRef.current = null;
    setInviteQuery("");
    setInviteResults([]);
    setInviteSent(null);
  };

  // ソケット接続状態 + サーバーからのイベント登録。
  useEffect(() => {
    const socket = getSocket();
    const onConnect = () => setConnected(true);
    const onDisconnect = () => setConnected(false);
    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    setConnected(socket.connected);
    onState((state) => {
      stateRef.current = state;
      // カウントダウン表示 (FighterGame と同じしきい値: 3.2秒 → 3・2・1)。
      // 表示する数字が変わるときだけ更新する。
      const n = state.countdown > 0
        ? state.countdown > 2.2 ? "3" : state.countdown > 1.2 ? "2" : "1"
        : null;
      setCountdownNum((prev) => (prev === n ? prev : n));
      setGoFlash((prev) => {
        const go = state.goTimer > 0;
        return prev === go ? prev : go;
      });
      maxStocksRef.current = Math.max(maxStocksRef.current, state.fighters[0].stocks, state.fighters[1].stocks);
      setHud((prev) => {
        const next = {
          p1: { name: state.fighters[0].name, damage: Math.round(state.fighters[0].damage), stocks: state.fighters[0].stocks },
          p2: { name: state.fighters[1].name, damage: Math.round(state.fighters[1].damage), stocks: state.fighters[1].stocks },
          time: state.time, over: state.over,
        };
        if (prev && prev.p1.damage === next.p1.damage && prev.p2.damage === next.p2.damage
          && prev.p1.stocks === next.p1.stocks && prev.p2.stocks === next.p2.stocks && prev.over === next.over) return prev;
        return next;
      });
    });
    onStart((info: FighterStartInfo) => {
      setMySlot(info.you);
      setOpponentName(info.opponentName);
      camRef.current = { scale: 1.2, x: STAGE_W / 2, y: 340 };
      prevDamageRef.current = [0, 0];
      popRef.current = [];
      sparkRef.current = [];
      koSplashRef.current = [];
      ringRef.current = [];
      flashRef.current = 0;
      prevStocksRef.current = [3, 3];
      maxStocksRef.current = 3;
      stocksInitRef.current = false;
      setGoFlash(false);
      setPhase("fight");
      setError(null);
    });
    onEnd((info: FighterEndInfo) => {
      setEndInfo(info);
      setPhase("result");
    });
    onError((msg) => setError(msg));
    return () => {
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
    };
  }, []);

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
      joinMatch(code, charId).then((res) => {
        setBusy(false);
        if (res.ok && res.matchId) {
          setMatchCode(res.matchId);
          setMatchUrl(`${window.location.origin}/games?fighter=${res.matchId}`);
          setMySlot(typeof res.you === "number" ? res.you : getMySlot());
          setPhase(res.started ? "fight" : "waiting");
        }
      });
      return;
    }
    if (existing) {
      // 復帰: サーバーが同一ユーザーとして再参加させる。
      // (復帰時はサーバー側が元のキャラクターを保持する。charId は無視される)
      setBusy(true);
      joinMatch(existing, charId).then((res) => {
        setBusy(false);
        if (res.ok && res.matchId) {
          setMatchCode(res.matchId);
          setMatchUrl(`${window.location.origin}/games?fighter=${res.matchId}`);
          setMySlot(typeof res.you === "number" ? res.you : getMySlot());
          setPhase(res.started ? "fight" : "waiting");
        } else {
          leaveMatch();
        }
      });
    }
  }, []);

  // Canvas 描画ループ (最新スナップショットをそのまま描く)。
  useEffect(() => {
    if (phase !== "fight" && phase !== "result") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = STAGE_W * dpr;
    canvas.height = STAGE_H * dpr;
    ctx.scale(dpr, dpr);
    let raf = 0;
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
      raf = requestAnimationFrame(render);
      const m = stateRef.current;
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
      m.fighters.forEach((f, i) => drawFighter(ctx, f, COLORS[i], m.time));
      // ダメージが増えたら数字と火花を出す (ヒットイベントがないためダメージ変化から作る)。
      m.fighters.forEach((f, i) => {
        const prev = prevDamageRef.current[i];
        const dmg = Math.round(f.damage);
        if (dmg > prev && f.stocks > 0) {
          const delta = dmg - prev;
          const px = f.x + f.w / 2;
          const py = f.y - 10;
          popRef.current.push({ x: px, y: py, text: `+${delta}%`, life: 50, big: delta >= 10 });
          sparkRef.current.push({ x: px, y: f.y + f.h / 2, life: 26, max: 26, big: delta >= 10 });
        }
        prevDamageRef.current[i] = dmg;
      });
      // ストックが減ったら KO スプラッシュ (ヒットイベントがないためストック変化から作る)。
      // KO 位置はスナップショットでは分からないため、2人の中心に出す。
      if (!stocksInitRef.current) {
        prevStocksRef.current = [m.fighters[0].stocks, m.fighters[1].stocks];
        stocksInitRef.current = true;
      } else {
        m.fighters.forEach((f, i) => {
          if (f.stocks < prevStocksRef.current[i]) {
            const cx = (f0.x + f0.w / 2 + f1.x + f1.w / 2) / 2;
            const cy = (f0.y + f0.h / 2 + f1.y + f1.h / 2) / 2;
            koSplashRef.current.push({ x: cx, y: cy, life: 75, max: 75, final: f.stocks === 0, text: "K.O.!", sub: f.name });
            ringRef.current.push({ x: cx, y: cy, life: 26, max: 26 });
            flashRef.current = 1;
          }
          prevStocksRef.current[i] = f.stocks;
        });
      }
      popRef.current = popRef.current.filter((p) => p.life > 0);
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
      sparkRef.current = sparkRef.current.filter((sp) => sp.life > 0);
      for (const sp of sparkRef.current) {
        sp.life -= 1;
        const prog = 1 - sp.life / sp.max;
        ctx.save();
        ctx.globalAlpha = Math.max(0, sp.life / sp.max);
        ctx.strokeStyle = sp.big ? "#ffd60a" : "#ffffff";
        ctx.lineWidth = sp.big ? 8 : 4;
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          const r0 = 8 + prog * 14;
          const r1 = (sp.big ? 56 : 36) + prog * 20;
          ctx.beginPath();
          ctx.moveTo(sp.x + Math.cos(a) * r0, sp.y + Math.sin(a) * r0);
          ctx.lineTo(sp.x + Math.cos(a) * r1, sp.y + Math.sin(a) * r1);
          ctx.stroke();
        }
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, sp.big ? 16 : 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      drawFx();
      // 名前と「あなた」表示
      ctx.font = "bold 20px system-ui, sans-serif";
      ctx.textAlign = "center";
      m.fighters.forEach((f, i) => {
        if (f.stocks <= 0) return;
        const label = f.name + (mySlot === i + 1 ? " (あなた)" : "");
        ctx.lineWidth = 4;
        ctx.strokeStyle = "rgba(0,0,0,0.7)";
        ctx.strokeText(label, f.x + f.w / 2, f.y - 10);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(label, f.x + f.w / 2, f.y - 10);
      });
      ctx.restore();
      // 画面フラッシュ (KO 時の白い閃光。画面固定)。
      if (flashRef.current > 0.02) {
        const a = flashRef.current * 0.5;
        const g = ctx.createRadialGradient(STAGE_W / 2, STAGE_H / 2, 80, STAGE_W / 2, STAGE_H / 2, 900);
        g.addColorStop(0, `rgba(255,255,255,${a})`);
        g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, STAGE_W, STAGE_H);
        flashRef.current *= 0.86;
      }
    };
    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, [phase, mySlot]);

  // キーボード入力: 対戦中だけ有効。
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (phaseRef.current !== "fight") return;
      if (!GAME_KEYS.includes(e.code)) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      e.preventDefault();
      if (!e.repeat) {
        if (KEY_JUMP.includes(e.code) || KEY_ATTACK.includes(e.code)
          || KEY_SPECIAL.includes(e.code) || KEY_GRAB.includes(e.code) || KEY_TAUNT.includes(e.code)) edgeRef.current.add(e.code);
        keysRef.current.add(e.code);
      }
    };
    const up = (e: KeyboardEvent) => {
      keysRef.current.delete(e.code);
    };
    // ウィンドウからフォーカスが外れたら押下中のキーを全解除する
    // (Alt+Tab などで離れたままキーが刺さりっぱなしになるのを防ぐ)。
    const blur = () => {
      keysRef.current.clear();
      edgeRef.current.clear();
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
    const timer = setInterval(() => {
      const keys = keysRef.current;
      const edges = edgeRef.current;
      const touch = touchRef.current;
      const has = (list: string[]) => list.some((c) => keys.has(c) || edges.has(c));
      const input: FighterInput = {
        left: has(KEY_LEFT) || touch.left,
        right: has(KEY_RIGHT) || touch.right,
        jump: has(KEY_JUMP) || touch.jump,
        attack: has(KEY_ATTACK) || touch.attack,
        down: has(KEY_DOWN) || touch.down,
        shield: has(KEY_SHIELD) || touch.shield,
        up: has(KEY_UP) || touch.up,
        special: has(KEY_SPECIAL) || touch.special,
        grab: has(KEY_GRAB) || touch.grab,
        taunt: has(KEY_TAUNT) || touch.taunt,
      };
      edges.clear();
      // 押した瞬間だけの入力はここで消す。攻撃は押し続けてスマッシュをためるため
      // ホールドのまま残す (キーボードと同じ挙動)。
      // ジャンプはホールド式 (押し続けるとフルホップ、3F以内に離すと小ジャンプ)。
      touch.special = false;
      touch.grab = false;
      touch.taunt = false;
      sendInput(input);
    }, 1000 / 60);
    return () => clearInterval(timer);
  }, [phase]);

  const handleCreate = async () => {
    if (!connected) { setError("接続が必要です。ログアウト→ログインし直すと直ることがあります。"); return; }
    setError(null);
    setBusy(true);
    const res = await createMatch(stageId, charId);
    setBusy(false);
    if (res.ok && res.matchId) {
      setMatchCode(res.matchId);
      setMatchUrl(`${window.location.origin}${res.url || `/games?fighter=${res.matchId}`}`);
      setMySlot(1);
      setPhase("waiting");
    }
  };

  const handleJoin = async () => {
    const code = joinCode.trim().toUpperCase();
    if (!code) { setError("コードを入力してください。"); return; }
    if (!connected) { setError("接続が必要です。ログアウト→ログインし直すと直ることがあります。"); return; }
    setError(null);
    setBusy(true);
    const res = await joinMatch(code, charId);
    setBusy(false);
    if (res.ok && res.matchId) {
      setMatchCode(res.matchId);
      setMatchUrl(`${window.location.origin}/games?fighter=${res.matchId}`);
      setMySlot(typeof res.you === "number" ? res.you : getMySlot());
      setPhase(res.started ? "fight" : "waiting");
    }
  };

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
  const endReasonText =
    endInfo?.reason === "opponent-left" ? "相手が退出しました。"
    : endInfo?.reason === "disconnect" ? "相手の接続が切れました（10秒間復帰がありませんでした）。"
    : "";

  return (
    <div className="game-shell">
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
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-lg font-bold text-white">オンライン対戦</h3>
        {!connected && (
          <span className="rounded-full bg-red-500/20 px-3 py-1 text-xs font-bold text-red-300">再接続中…</span>
        )}
      </div>

      {!connected && (
        <div className="mb-3 rounded-xl border border-red-400/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          接続が必要です。ログアウト→ログインし直すと直ることがあります。
        </div>
      )}
      {error && (
        <div className="mb-3 rounded-xl border border-yellow-400/40 bg-yellow-500/10 px-4 py-3 text-sm text-yellow-200">
          {error}
        </div>
      )}

      {phase === "lobby" && (
        <div className="space-y-4">
          <p className="text-sm text-white/80">
            対戦コードを作って相手に送るか、もらったコードで参加します。対戦はサーバーで進行するので、どちらかが遅れても判定はズレません。
          </p>
          <div>
            <div className="mb-2 text-sm font-bold text-white">ステージ</div>
            <StageSelectGrid stageId={stageId} onSelect={setStageId} />
          </div>
          <div>
            <div className="mb-2 text-sm font-bold text-white">キャラクター</div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {CHARACTER_LIST.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCharId(c.id)}
                  className={`relative rounded-xl border px-3 py-2 text-left transition active:scale-95 ${charId === c.id ? "border-yellow-300 bg-white/20 ring-2 ring-yellow-300 scale-[1.03] shadow-[0_0_20px_rgba(255,214,10,0.4)]" : "border-white/15 bg-white/5 hover:bg-white/10 hover:scale-[1.02]"}`}
                >
                  {charId === c.id && (
                    <span className="absolute right-2 top-2 rounded-full bg-yellow-300 px-2 py-0.5 text-[10px] font-black text-slate-900">選択中</span>
                  )}
                  <div className="flex items-center gap-2">
                    <span className="h-4 w-4 shrink-0 rounded-full border border-white/40" style={{ backgroundColor: c.colors.main }} />
                    <span className="text-sm font-bold text-white">{c.name}</span>
                  </div>
                  <div className="mt-1 text-[11px] leading-snug text-white/60">{c.desc}</div>
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowMoves((v) => !v)}
            className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white/85 hover:bg-white/20"
          >
            {showMoves ? "わざリストを閉じる" : `${getCharacter(charId).name} のわざリストを見る (発生フレーム付き)`}
          </button>
          {showMoves && (
            <div className="rounded-2xl border border-white/15 bg-white/5 p-3">
              <div className="mb-1 text-sm font-bold text-white">{getCharacter(charId).name} のわざ</div>
              <MoveList charId={charId} />
            </div>
          )}
          <button
            type="button"
            onClick={handleCreate}
            disabled={busy || !connected}
            className="game-btn-primary w-full transition hover:brightness-110 active:scale-[0.99] disabled:opacity-50"
          >
            {busy ? "作成中…" : "対戦を作る"}
          </button>
          <div className="flex gap-2">
            <input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
              placeholder="コードを入力 (例: K7Q2XA)"
              className="min-w-0 flex-1 rounded-xl border border-white/20 bg-white/10 px-4 py-2 text-white placeholder:text-white/40"
            />
            <button
              type="button"
              onClick={handleJoin}
              disabled={busy || !connected || !joinCode}
              className="rounded-xl bg-white px-5 py-2 font-bold text-slate-900 disabled:opacity-50"
            >
              参加する
            </button>
          </div>
          <div className="rounded-2xl border border-white/15 bg-white/5 p-3">
            <div className="mb-1 text-sm font-bold text-white">操作</div>
            <ControlsLegend />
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
          </div>
          <div>
            <div className="mb-2 text-sm font-bold text-white">DMで招待する</div>
            <input
              value={inviteQuery}
              onChange={(e) => { setInviteQuery(e.target.value); setInviteSent(null); }}
              placeholder="ユーザー名で検索"
              className="w-full rounded-xl border border-white/20 bg-white/10 px-4 py-2 text-white placeholder:text-white/40"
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

      {(phase === "fight" || phase === "result") && (
        <div className="space-y-3">
          {/* HUD */}
          <div className="flex items-stretch gap-2">
            <div className="flex-1 rounded-xl bg-white/10 px-3 py-2" style={{ borderTop: `3px solid ${COLORS[0]}` }}>
              <div className="truncate text-xs text-white/70">
                {hud?.p1.name || "プレイヤー1"}{mySlot === 1 ? " (あなた)" : ""}
              </div>
              <div className="flex items-end gap-2">
                <span className="text-3xl font-black" style={{ color: damageColor(hud?.p1.damage || 0) }}>
                  <span key={hud?.p1.damage ?? 0} className="fg-dmg-pop">{hud?.p1.damage ?? 0}</span>%
                </span>
                <span className="pb-1 text-base">
                  <span style={{ color: COLORS[0] }}>{"●".repeat(Math.max(0, hud?.p1.stocks ?? 3))}</span>
                  <span className="text-white/25">{"○".repeat(Math.max(0, maxStocksRef.current - (hud?.p1.stocks ?? 3)))}</span>
                </span>
              </div>
            </div>
            <div className="flex flex-col items-center justify-center rounded-xl bg-white/10 px-4 py-2">
              <span className="text-xl font-black text-white">{hud ? formatTime(hud.time) : "0:00"}</span>
              <span className="text-[11px] text-white/60">{getStage(stateRef.current?.stageId || stageId).name}</span>
            </div>
            <div className="flex-1 rounded-xl bg-white/10 px-3 py-2 text-right" style={{ borderTop: `3px solid ${COLORS[1]}` }}>
              <div className="truncate text-xs text-white/70">
                {hud?.p2.name || "プレイヤー2"}{mySlot === 2 ? " (あなた)" : ""}
              </div>
              <div className="flex items-end justify-end gap-2">
                <span className="pb-1 text-base">
                  <span className="text-white/25">{"○".repeat(Math.max(0, maxStocksRef.current - (hud?.p2.stocks ?? 3)))}</span>
                  <span style={{ color: COLORS[1] }}>{"●".repeat(Math.max(0, hud?.p2.stocks ?? 3))}</span>
                </span>
                <span className="text-3xl font-black" style={{ color: damageColor(hud?.p2.damage || 0) }}>
                  <span key={hud?.p2.damage ?? 0} className="fg-dmg-pop">{hud?.p2.damage ?? 0}</span>%
                </span>
              </div>
            </div>
          </div>

          <div className="relative overflow-hidden rounded-2xl border border-white/15">
            <canvas ref={canvasRef} className="block h-auto w-full" style={{ aspectRatio: "16 / 9" }} />
            {/* タッチ操作 (キャンバス上のオーバーレイ: 左下が移動、右下がアクション。半透明でゲームが見える) */}
            {phase === "fight" && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-end justify-between p-2 md:hidden" aria-label="タッチ操作">
                {/* 左: 移動 Dパッド */}
                <div className="pointer-events-auto relative h-[200px] w-[192px]">
                  <button type="button" {...holdProps("up")} aria-label="上" className="absolute left-[64px] top-0 h-16 w-16 rounded-full border border-white/30 bg-slate-900/45 text-lg font-black text-white active:bg-slate-700/60 touch-none">↑</button>
                  <button type="button" {...holdProps("left")} aria-label="左" className="absolute left-0 top-[68px] h-16 w-16 rounded-full border border-white/30 bg-slate-900/45 text-lg font-black text-white active:bg-slate-700/60 touch-none">◀</button>
                  <button type="button" {...holdProps("right")} aria-label="右" className="absolute left-[128px] top-[68px] h-16 w-16 rounded-full border border-white/30 bg-slate-900/45 text-lg font-black text-white active:bg-slate-700/60 touch-none">▶</button>
                  <button type="button" {...holdProps("down")} aria-label="下" className="absolute left-[64px] top-[136px] h-16 w-16 rounded-full border border-white/30 bg-slate-900/45 text-lg font-black text-white active:bg-slate-700/60 touch-none">↓</button>
                </div>
                {/* 右: アクションクラスター (攻撃が一番大きい) */}
                <div className="pointer-events-auto relative h-[200px] w-[304px]">
                  <button type="button" {...holdProps("shield")} aria-label="シールド" className="absolute right-0 bottom-[128px] h-[72px] w-[72px] rounded-full border border-white/30 bg-slate-400/55 text-xs font-black text-white active:bg-slate-300/70 touch-none">シールド</button>
                  <button type="button" onPointerDown={() => touchTap("special")} aria-label="必殺" className="absolute right-[128px] bottom-[112px] h-[72px] w-[72px] rounded-full border border-white/30 bg-red-500/60 text-sm font-black text-white active:bg-red-400/80 touch-none">必殺</button>
                  <button type="button" {...holdProps("jump")} aria-label="ジャンプ" className="absolute right-[128px] bottom-0 h-24 w-24 rounded-full border border-white/30 bg-sky-500/60 text-sm font-black text-white active:bg-sky-400/80 touch-none">ジャンプ</button>
                  <button type="button" {...holdProps("attack")} aria-label="攻撃" className="absolute right-0 bottom-0 h-28 w-28 rounded-full border-2 border-white/40 bg-emerald-500/65 text-xl font-black text-white active:bg-emerald-400/85 touch-none">攻撃</button>
                  <button type="button" onPointerDown={() => touchTap("grab")} aria-label="つかみ" className="absolute right-[240px] bottom-0 h-16 w-16 rounded-full border border-white/30 bg-purple-500/60 text-sm font-black text-white active:bg-purple-400/80 touch-none">つかみ</button>
                  <button type="button" onPointerDown={() => touchTap("taunt")} aria-label="アピール" className="absolute right-[240px] bottom-[80px] h-14 w-14 rounded-full border border-white/30 bg-amber-500/60 text-xs font-black text-white active:bg-amber-400/80 touch-none">アピール</button>
                </div>
              </div>
            )}

            {phase === "fight" && (countdownNum || goFlash) && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <span key={goFlash ? "GO" : countdownNum} className="fg-cd-pop text-8xl font-black text-white drop-shadow-[0_2px_16px_rgba(0,0,0,0.9)]">{goFlash ? "GO!" : countdownNum}</span>
              </div>
            )}
          </div>


          <div className="rounded-2xl border border-white/15 bg-white/5 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-bold text-white">操作・わざリスト</span>
              <button
                type="button"
                onClick={() => setShowMovesFight((v) => !v)}
                className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white/85 hover:bg-white/20"
              >
                {showMovesFight ? "閉じる" : `${getCharacter(charId).name} のわざを見る`}
              </button>
            </div>
            {showMovesFight ? (
              <div className="mt-2">
                <MoveList charId={charId} />
              </div>
            ) : (
              <div className="mt-2">
                <ControlsLegend />
              </div>
            )}
          </div>

          {phase === "fight" && (
            <button
              type="button"
              onClick={resetToLobby}
              className="w-full rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white/80 hover:bg-white/10"
            >
              対戦を抜ける（不戦敗になります）
            </button>
          )}

          {phase === "result" && endInfo && (
            <div className="rounded-2xl border border-white/15 bg-white/5 p-4 text-center">
              <div className="fg-game-in text-yellow-300 font-black text-4xl tracking-widest">GAME!</div>
              <div className="fg-fade-up mt-1 text-3xl font-black text-white">{iWon ? "勝利！" : "敗北…"}</div>
              {endReasonText && <p className="mt-1 text-sm text-white/70">{endReasonText}</p>}
              {hud && (
                <p className="mt-2 text-sm text-white/80">
                  {hud.p1.name} {hud.p1.damage}% / {hud.p2.name} {hud.p2.damage}%
                </p>
              )}
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  onClick={resetToLobby}
                  className="flex-1 rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white/80 hover:bg-white/10"
                >
                  ロビーに戻る
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    resetToLobby();
                    await handleCreate();
                  }}
                  className="game-btn-primary flex-1"
                >
                  もう一度対戦する
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
