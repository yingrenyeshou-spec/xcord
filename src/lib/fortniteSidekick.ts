// フォートナイトのサイドキック（L-35・Team B）。
// チョッパー（トニートニー・チョッパー）を第1号として、ロビーと試合中で
// プレイヤーの横を歩く相棒を描くための共有ヘルパー。
// データ層（SidekickDef / SIDEKICKS / 装備の保存）は Team A が
// src/lib/fortniteCosmetics.ts に実装済みで、ここでは Team A の API
// （getEquippedSidekick / getSidekickById）をそのまま読む。
// サイドキックは見た目だけの存在：当たり判定・HP・ダメージ・建築・
// アイテム拾得は一切なし。敵・ボット・他プレイヤーには付けない（自分の分だけ）。
import type * as ThreeTypes from "three";
import {
  getEquippedSidekick,
  getSidekickById,
  type FortniteSkin,
  type SidekickDef,
} from "./fortniteCosmetics";

export type { SidekickDef };

/** 第1号サイドキックの id（Team A の SIDEKICKS と同じ）。 */
export const CHOPPER_SIDEKICK_ID = "chopper";

/**
 * 装備中のサイドキック定義。未装備（相棒なし）は null。
 * Team A の getEquippedSidekick を読むだけ（localStorage 1回）。
 * フレーム毎に呼ばないこと（マッチ開始時とロッカー変更時に読む）。
 */
export function loadEquippedSidekickDef(): SidekickDef | null {
  try {
    return getEquippedSidekick();
  } catch {
    return null;
  }
}

/** 追従の目標オフセット（m）：進行方向の右＋少し後ろ。 */
export const SIDEKICK_FOLLOW_RIGHT = 0.9;
export const SIDEKICK_FOLLOW_BACK = 0.6;
/** これ以上離れたら補間せず目標位置に寄せる（m）。 */
export const SIDEKICK_SNAP_DIST = 8;
/** 追従の補間率（1/秒。指数補間。ワープではなく追う）。 */
export const SIDEKICK_LERP_RATE = 5;

/**
 * 進行方向（yaw。yaw=0 で -Z が前。エンジンと共通）に対する
 * サイドキックの目標位置（ワールド座標の x / z。y は呼び出し側で
 * 地面高 state.world.heightAt に置き換える）。
 */
export function sidekickTargetPos(
  playerPos: { x: number; z: number },
  yaw: number,
): { x: number; z: number } {
  const fwX = -Math.sin(yaw);
  const fwZ = -Math.cos(yaw);
  const rtX = Math.cos(yaw);
  const rtZ = -Math.sin(yaw);
  return {
    x: playerPos.x + rtX * SIDEKICK_FOLLOW_RIGHT - fwX * SIDEKICK_FOLLOW_BACK,
    z: playerPos.z + rtZ * SIDEKICK_FOLLOW_RIGHT - fwZ * SIDEKICK_FOLLOW_BACK,
  };
}

/**
 * 追従1ステップ（純粋関数。プローブ用）。現在位置を目標へ指数補間で近づける。
 * 離れすぎたらスナップする（テレポートではなく「近くに寄せる」）。
 */
export function stepSidekickFollow(
  cur: { x: number; y: number; z: number },
  target: { x: number; y: number; z: number },
  dt: number,
): { x: number; y: number; z: number } {
  const dx = target.x - cur.x;
  const dz = target.z - cur.z;
  if (Math.hypot(dx, dz) > SIDEKICK_SNAP_DIST) return { ...target };
  const k = 1 - Math.exp(-SIDEKICK_LERP_RATE * dt);
  return {
    x: cur.x + dx * k,
    y: cur.y + (target.y - cur.y) * k,
    z: cur.z + dz * k,
  };
}

/** buildSidekickGroup が返すもの（歩行スイング用に四肢のピボットも返す）。 */
export interface SidekickFigure {
  group: ThreeTypes.Group;
  armL: ThreeTypes.Group;
  armR: ThreeTypes.Group;
  legL: ThreeTypes.Group;
  legR: ThreeTypes.Group;
}

/**
 * サイドキックの箱キャラを組む。高さ 約1.35m（試合中のキャラ 約2.42m の
 * 0.55倍ほど）。色は SidekickDef から取るため、将来のサイドキックにも流用可。
 * 腕・脚は肩／股関節を支点にしたグループで、歩行スイングを付けられる。
 * チョッパーらしさ：ピンクの帽子・ツノ・ピンクの鼻（色は Def の accent）。
 */
export function buildSidekickGroup(
  THREE: typeof import("three"),
  def: SidekickDef,
): SidekickFigure {
  const hex = (c: string): number => parseInt(c.slice(1), 16);
  const shirtMat = new THREE.MeshLambertMaterial({ color: hex(def.shirtColor) });
  const pantsMat = new THREE.MeshLambertMaterial({ color: hex(def.pantsColor) });
  const skinMat = new THREE.MeshLambertMaterial({ color: hex(def.skinColor) });
  const accentMat = new THREE.MeshLambertMaterial({ color: hex(def.accentColor) });
  const darkMat = new THREE.MeshLambertMaterial({ color: 0x5d4037 });
  const eyeMat = new THREE.MeshLambertMaterial({ color: 0x1a1a1a });
  const group = new THREE.Group();
  const box = (
    w: number,
    h: number,
    d: number,
    mat: ThreeTypes.Material,
    x: number,
    y: number,
    z: number,
  ): ThreeTypes.Mesh => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    group.add(mesh);
    return mesh;
  };
  // 脚（股関節ピボット）・靴
  const makeLeg = (side: -1 | 1): ThreeTypes.Group => {
    const pivot = new THREE.Group();
    pivot.position.set(0.11 * side, 0.46, 0);
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.46, 0.16), pantsMat);
    leg.position.y = -0.23;
    leg.castShadow = true;
    pivot.add(leg);
    const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.08, 0.24), accentMat);
    shoe.position.set(0, -0.42, 0.03);
    shoe.castShadow = true;
    pivot.add(shoe);
    group.add(pivot);
    return pivot;
  };
  const legL = makeLeg(-1);
  const legR = makeLeg(1);
  // 胴体・アクセントの帯
  box(0.44, 0.44, 0.26, shirtMat, 0, 0.68, 0);
  box(0.46, 0.08, 0.28, accentMat, 0, 0.84, 0);
  // 腕（肩ピボット）・手
  const makeArm = (side: -1 | 1): ThreeTypes.Group => {
    const pivot = new THREE.Group();
    pivot.position.set(0.28 * side, 0.88, 0);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.4, 0.11), shirtMat);
    arm.position.y = -0.2;
    arm.castShadow = true;
    pivot.add(arm);
    const hand = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.09, 0.11), skinMat);
    hand.position.y = -0.42;
    hand.castShadow = true;
    pivot.add(hand);
    group.add(pivot);
    return pivot;
  };
  const armL = makeArm(-1);
  const armR = makeArm(1);
  // 頭・ピンクの帽子・ツノ・目・鼻（正面は +Z。プレイヤーと同じ向きで描く）
  box(0.36, 0.36, 0.36, skinMat, 0, 1.1, 0);
  box(0.44, 0.04, 0.44, accentMat, 0, 1.27, 0);
  box(0.4, 0.09, 0.4, accentMat, 0, 1.31, 0);
  for (const side of [-1, 1] as const) {
    const antler = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.24, 0.05), darkMat);
    antler.position.set(0.13 * side, 1.4, 0);
    antler.rotation.z = -0.35 * side;
    antler.castShadow = true;
    group.add(antler);
    const tine = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.04, 0.04), darkMat);
    tine.position.set(0.2 * side, 1.46, 0);
    tine.castShadow = true;
    group.add(tine);
    const eye = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.07, 0.02), eyeMat);
    eye.position.set(0.08 * side, 1.12, 0.185);
    group.add(eye);
  }
  box(0.07, 0.06, 0.03, accentMat, 0, 1.04, 0.185);
  return { group, armL, armR, legL, legR };
}

/**
 * CSS フォールバック（FortniteSkinFigure）用の疑似スキン。
 * 色は Team A の SIDEKICKS 定義から取る（直書きしない）。
 */
export function sidekickDefToSkin(def: SidekickDef): FortniteSkin {
  return {
    id: def.id,
    name: def.name,
    description: def.description,
    set: def.set,
    rarity: def.rarity,
    shirtColor: def.shirtColor,
    pantsColor: def.pantsColor,
    skinColor: def.skinColor,
    accentColor: def.accentColor,
    price: def.price,
    limitedUntil: def.limitedUntil,
    passOnly: def.passOnly,
  };
}

/** チョッパーの定義（Team A の SIDEKICKS から。無いときは undefined）。 */
export function getChopperSidekickDef(): SidekickDef | undefined {
  return getSidekickById(CHOPPER_SIDEKICK_ID);
}
