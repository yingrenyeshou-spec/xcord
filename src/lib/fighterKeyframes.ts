// src/lib/fighterKeyframes.ts — 1Fキーフレーム補間 (SMASH_FRAMES_2026-11-15)。
// smash-frames.json から生成したポーズ表 + 攻撃進行フレームでの線形補間。
// 描画専用。エンジン (fighterEngine.ts)・server.js からは import しない (移植対象外)。
// 生成: python3 ~/workspace/xcord-impl/frames/generate_table.py
// 出典: SmashWiki のヒットボックス可視化GIF (GIF 1コマ = ゲーム 1F。表示間隔が
// ゲームFを符号化しているものは換算済み。§9 で PIL 再抽出・再確認済み)。
// 規約:
// - pose のキーは UI の PoseVals と同じ 14 項目。
// - tumble の符号は正 = 頭が向き方向へ倒れる (drawCharacter は scale(facing,1)
//   の後に rotate(lean + tumble) するため。正の回転は頭を前方へ倒す)。
// - キーフレーム間に無い項目は前のキーフレームの値を引き継ぐ (accumulate)。
// - 投げは解放後のフォロースルーのみ使う (風呂敷前のコマは相手に覆われ未確認)。
// - 空きポーズ (pose: {}) のキーフレーム・技は表に入れない (従来の3表へフォールバック)。

export type KeyframePose = {
  armUp?: number; armReach?: number; armBackReach?: number; armBackUp?: number;
  legFwdX?: number; legFwdLift?: number; legBackX?: number; legBackLift?: number;
  lean?: number; crouch?: number; scaleY?: number; scaleX?: number; bobY?: number;
  tumble?: number;
};

export type KeyframeList = ReadonlyArray<readonly [number, KeyframePose]>;

// BEGIN GENERATED TABLE
export const FIGHTER_KEYFRAMES: Record<string, Record<string, KeyframeList>> = {
  bowser: {
    bair: [[1,{armReach:0.3}],[4,{armBackReach:0.5,lean:-0.05,legBackLift:6,legBackX:-8}],[8,{armBackReach:0.8,lean:-0.12,legBackLift:8,legBackX:-14,scaleY:0.97}],[9,{armBackReach:1,lean:-0.2,legBackLift:8,legBackX:-18,scaleY:0.97}],[11,{armBackReach:1,lean:-0.2,legBackLift:8,legBackX:-18,scaleY:0.97}],[27,{armBackReach:0.3,lean:-0.05,legBackX:-8}],[44,{armReach:0.3}]],
    bthrow: [[1,{armReach:0.8,lean:0.1}],[12,{armBackReach:0.6,lean:-0.1}],[19,{armBackReach:1,armBackUp:0.3,lean:-0.2,legBackX:-8}],[25,{armBackReach:0.6,lean:-0.1}],[38,{armReach:0.3}]],
    dair: [[1,{armReach:0.3}],[8,{lean:0.1,legBackLift:10,legFwdLift:10,tumble:0.8}],[16,{legBackLift:12,legFwdLift:12,tumble:2.6}],[17,{legBackLift:8,legFwdLift:8,scaleY:0.95,tumble:3.14}],[33,{legBackX:-4,legFwdX:4,tumble:3.14}],[49,{tumble:3.14}],[63,{lean:0.1,tumble:1.6}],[77,{armReach:0.3}]],
    dash: [[1,{crouch:0.6,lean:0.2,scaleX:1.05}],[5,{crouch:0.4,lean:0.25}],[10,{lean:0.4,legFwdX:10,scaleX:1.1}],[11,{armReach:0.6,lean:0.55,legBackX:-10,legFwdX:14,scaleX:1.15}],[14,{armReach:0.6,lean:0.55,legBackX:-10,legFwdX:14,scaleX:1.15}],[34,{crouch:0.5,lean:0.1}],[55,{crouch:0.2}]],
    downB: [[1,{armUp:-0.3,crouch:0.6,lean:0.1}],[5,{armUp:-0.5,crouch:0.8,scaleX:1.1,scaleY:0.9}],[10,{armUp:-0.4,crouch:0.8,scaleY:0.88}],[11,{crouch:0.3,lean:-0.1,legFwdLift:8,scaleY:1.05}],[24,{armBackUp:1,armUp:1,lean:-0.05,legBackLift:6,legFwdLift:6,scaleY:1.05}],[38,{armUp:-0.5,crouch:0.8,scaleX:1.1,scaleY:0.9}]],
    dsmash: [[1,{armReach:0.5,crouch:0.4,lean:0.1}],[6,{armReach:0.3,crouch:0.5,lean:0.05}],[11,{armReach:0.6,crouch:0.4,lean:0.1}],[12,{armReach:1,armUp:-0.4,crouch:0.4,lean:0.18,legFwdX:8}],[14,{armReach:1,armUp:-0.4,crouch:0.4,lean:0.18,legFwdX:8}],[28,{armBackReach:-1,armBackUp:-0.4,crouch:0.4,lean:-0.18,legBackX:-8}],[43,{armReach:0.3,crouch:0.4,lean:0.05}],[72,{armReach:0.3,crouch:0.3}]],
    dthrow: [[1,{armReach:0.8,crouch:0.2}],[17,{armReach:0.6,armUp:0.8,lean:-0.1,scaleY:1.05}],[34,{crouch:0.5,lean:0.4,scaleX:1.1}],[35,{crouch:0.6,lean:0.3,scaleX:1.15}],[45,{crouch:0.6,lean:0.3,scaleX:1.15}],[64,{crouch:0.6,lean:0.1}],[84,{crouch:0.3}]],
    dtilt: [[1,{armReach:0.3,crouch:0.6}],[5,{armReach:0.2,armUp:-0.5,crouch:0.7}],[9,{armReach:0.4,armUp:-0.5,crouch:0.7}],[10,{armReach:0.9,armUp:-0.5,crouch:0.7}],[13,{armReach:1,armUp:-0.5,crouch:0.7,lean:0.1}],[17,{armReach:1,armUp:-0.5,crouch:0.7,lean:0.15,legFwdX:6}],[31,{armReach:0.4,crouch:0.6}],[45,{armReach:0.3,crouch:0.4}]],
    fair: [[1,{armReach:0.3,legFwdX:4}],[5,{armReach:0.3,armUp:0.8,lean:0.05}],[10,{armReach:0.2,armUp:1,lean:-0.05,scaleY:1.04}],[11,{armReach:0.8,armUp:0.6,lean:0.1}],[12,{armReach:1,armUp:-0.5,lean:0.16,legFwdX:6}],[14,{armReach:1,armUp:-0.6,lean:0.18,legFwdX:8}],[27,{armReach:0.5,armUp:-0.2,lean:0.1}],[41,{armReach:0.3,lean:0.05}]],
    fsmash: [[1,{armBackReach:-0.3,crouch:0.4,lean:0.05}],[11,{armBackReach:-0.4,crouch:0.3,lean:-0.1,legFwdLift:8}],[21,{crouch:0.5,lean:-0.05,legFwdX:8}],[22,{armReach:1,armUp:-0.2,lean:0.5,legBackLift:6,legBackX:-14,legFwdLift:6,legFwdX:18,scaleX:1.15}],[24,{armReach:1,lean:0.5,legBackX:-14,legFwdX:18,scaleX:1.15}],[27,{armReach:0.8,lean:0.45,legBackX:-12,legFwdX:16,scaleX:1.12}],[48,{armReach:0.3,crouch:0.5,lean:0.1}],[69,{armReach:0.3,crouch:0.3}]],
    fthrow: [[1,{armBackReach:0.5,armReach:0.8,crouch:0.2,lean:0.1}],[19,{armReach:0.6,crouch:0.3,lean:-0.05}],[36,{armReach:1,armUp:0.6,lean:0.15,legFwdX:8}],[38,{armReach:0.8,armUp:0.4,lean:0.2}],[58,{armReach:0.4,lean:0.1}]],
    ftilt: [[1,{armReach:0.3,lean:0.05}],[5,{armBackReach:0.4,armReach:0.3,lean:-0.05}],[9,{armReach:0.5,lean:0.05}],[10,{armReach:1,armUp:-0.1,lean:0.14}],[12,{armReach:1,armUp:-0.2,lean:0.16,legFwdX:6}],[14,{armReach:1,armUp:-0.2,lean:0.16,legFwdX:6}],[25,{armReach:0.6,lean:0.1}],[37,{armReach:0.3}]],
    jab: [[1,{armReach:0.3,lean:0.05}],[3,{armReach:0.3,lean:0.06}],[6,{armReach:0.7,lean:0.1}],[7,{armReach:1,armUp:0.05,lean:0.12}],[8,{armReach:1,armUp:0.05,lean:0.12}],[16,{armReach:0.4,lean:0.05}],[25,{armReach:0.3}]],
    nair: [[1,{armBackReach:0.4,armReach:0.4,legBackX:-6,legFwdX:6}],[4,{armBackReach:0.6,armReach:0.6,lean:0.05,legBackX:-10,legFwdX:10,scaleX:1.05}],[7,{armBackReach:0.8,armReach:0.8,lean:0.1,legBackX:-12,legFwdX:12,scaleX:1.08}],[8,{armBackReach:0.6,armReach:1,lean:0.08,legBackX:-12,legFwdX:12}],[18,{armBackReach:0.8,armReach:0.8,legBackX:-10,legFwdX:10,scaleX:1.1,tumble:1.57}],[29,{armBackReach:0.8,armReach:0.8,legBackX:-10,legFwdX:10,scaleX:1.1,tumble:1.57}],[38,{armBackReach:0.5,armReach:0.5,crouch:0.4,lean:0.05}],[47,{armReach:0.3,crouch:0.2,lean:0.05}]],
    sideB: [[1,{armBackReach:1,armReach:1,lean:0.1,legFwdX:6}],[17,{armBackReach:0.8,armReach:1,lean:0.15,legFwdX:8}],[34,{armBackReach:0.6,armReach:0.8,crouch:0.3,lean:0.25}],[52,{armReach:0.5,lean:0.1}]],
    uair: [[1,{armReach:0.3}],[4,{crouch:0.2,lean:0.1,legFwdLift:4}],[8,{crouch:0.3,lean:0.15,scaleY:0.95}],[9,{armUp:0.2,lean:-0.2,legFwdLift:6,scaleY:1.08}],[11,{armUp:0.2,lean:-0.22,scaleY:1.1}],[13,{lean:-0.15,scaleY:1.06}],[28,{lean:-0.05,scaleY:1}],[44,{armReach:0.3}]],
    upB: [[1,{crouch:0.5,legFwdLift:12,scaleX:1.05}],[3,{crouch:0.4,legBackLift:6,legFwdLift:14}],[5,{crouch:0.4,legFwdLift:10}],[6,{crouch:0.4,legBackLift:8,legFwdLift:8,scaleX:1.1}],[22,{crouch:0.4,legBackLift:8,legFwdLift:8,scaleX:1.1}],[39,{crouch:0.4,legBackLift:8,legFwdLift:10,scaleX:1.1}],[60,{armReach:0.3,crouch:0.6,scaleY:0.95}],[81,{crouch:0.3}]],
    usmash: [[1,{armUp:-0.2,crouch:0.5,lean:0.1}],[8,{armUp:-0.4,crouch:0.8,lean:0.1,scaleX:1.08,scaleY:0.92}],[15,{armUp:0.2,crouch:0.6,scaleY:1}],[16,{armUp:0.4,lean:-0.18,legBackLift:12,legFwdLift:12,scaleY:1.08}],[19,{armUp:0.4,lean:-0.18,legBackLift:12,legFwdLift:12,scaleY:1.1}],[23,{armUp:0.4,lean:-0.18,legBackLift:12,legFwdLift:12,scaleY:1.08}],[37,{armUp:0.4,lean:-0.18,legBackLift:12,legFwdLift:12,scaleY:1.08}],[40,{armUp:0.1,crouch:0.5,scaleY:1}],[57,{crouch:0.4}]],
    uthrow: [[1,{armReach:0.8,crouch:0.3}],[10,{armReach:0.6,armUp:0.5,crouch:0.4}],[20,{crouch:0.8,scaleX:1.1,scaleY:0.9}],[21,{crouch:0.8,scaleX:1.1,scaleY:0.9}],[39,{crouch:0.8,scaleX:1.1,scaleY:0.9}],[58,{crouch:0.6,scaleY:0.95}],[66,{crouch:0.4}],[74,{armReach:0.3}]],
    utilt: [[1,{armReach:0.3}],[5,{armReach:0.3,armUp:-0.4,crouch:0.5,lean:0.1}],[10,{armUp:-0.2,crouch:0.6,lean:0.05}],[11,{armReach:0.7,armUp:0.7,crouch:0.2,lean:0}],[13,{armBackUp:0.7,armUp:1,lean:-0.14,scaleY:1.05}],[16,{armBackReach:0.5,armBackUp:0.8,armUp:0.5,lean:-0.15}],[28,{armUp:0.2,lean:0}],[40,{armReach:0.3}]],
  },
  donkeyKong: {
    bair: [[1,{armReach:0.3,crouch:0.2,lean:-0.1,legBackLift:6,legBackX:-8}],[3,{lean:-0.15,legBackLift:8,legBackX:-10}],[6,{armBackReach:0.3,lean:-0.5,legBackLift:10,legBackX:-12}],[7,{armBackReach:0.5,lean:0.9,legBackLift:8,legBackX:-18}],[8,{armBackReach:0.5,lean:0.9,legBackLift:8,legBackX:-18}],[19,{armReach:0.3,lean:0.4,legBackLift:6,legBackX:-10}],[31,{armReach:0.2,lean:0.1,legBackLift:4,legFwdLift:4}]],
    bthrow: [[1,{armReach:0.5,crouch:0.4,lean:0.2}],[13,{armUp:0.6,crouch:0.4,lean:-0.2}],[15,{armBackReach:0.8,armBackUp:0.3,lean:-0.3}],[26,{armBackReach:0.8,lean:0.3}],[39,{lean:0.1}]],
    dair: [[1,{armBackUp:0.3,armUp:0.3,lean:0.15,legBackLift:4,legFwdLift:6}],[7,{armBackUp:0.6,armUp:0.6,lean:0.15,legFwdLift:6}],[13,{armBackUp:0.6,armUp:0.6,lean:0.2,legFwdLift:4,legFwdX:4}],[14,{armBackUp:0.6,armUp:0.6,lean:0.25,legBackLift:-10,legFwdLift:-10,scaleY:1.06}],[15,{armBackUp:0.6,armUp:0.6,lean:0.25,legBackLift:-8,legFwdLift:-10,scaleY:1.05}],[16,{armBackUp:0.6,armUp:0.6,lean:0.25,legBackLift:-8,legFwdLift:-10,scaleY:1.05}],[35,{armBackUp:0.5,armUp:0.7,lean:0.05,legFwdLift:4}],[54,{armUp:0.3,lean:0.15,legFwdLift:6}]],
    dash: [[1,{armReach:0.3,crouch:0.3,lean:0.3,legFwdX:10}],[9,{armReach:0.5,crouch:0.6,lean:0.5,scaleX:1.05,scaleY:0.9}],[11,{armReach:0.5,crouch:0.6,lean:0.5,scaleX:1.05,scaleY:0.9}],[22,{crouch:0.5,lean:0.4}],[34,{crouch:0.2,lean:0.15}]],
    downB: [[1,{armReach:0.2,armUp:1,crouch:0.4,lean:0.2}],[2,{armUp:1,crouch:0.4,lean:0.15}],[4,{armUp:1,crouch:0.4,lean:0.2}],[5,{armReach:1,armUp:-1,crouch:0.9,lean:0.9}],[10,{armReach:0.8,armUp:-0.3,crouch:0.6,lean:0.5}],[15,{armReach:1,armUp:-1,crouch:0.9,lean:0.9}],[18,{armReach:0.6,crouch:0.5,lean:0.4}],[21,{armUp:1,crouch:0.4,lean:0.2}]],
    downBAir: [[1,{armReach:0.4,armUp:-0.5,lean:0.3}],[9,{armReach:0.3,armUp:1,lean:0.2}],[18,{armUp:1,lean:0.3}],[19,{armReach:1,armUp:-0.6,lean:0.5}],[24,{armReach:0.8,armUp:-0.5,lean:0.45}],[30,{armReach:0.8,armUp:-0.7,lean:0.5}],[39,{armBackUp:0.4,armUp:0.6,lean:0.2}],[49,{armReach:0.4,armUp:-0.3,lean:0.25}]],
    dsmash: [[1,{armReach:0.2,crouch:0.5,lean:0.05}],[6,{armBackReach:0.3,armBackUp:1,crouch:0.5,lean:-0.05}],[12,{armBackReach:0.9,armReach:0.9,armUp:-0.8,crouch:0.8,lean:0.08,legBackX:-14,legFwdX:14,scaleY:0.94}],[13,{armBackReach:0.9,armReach:0.9,armUp:-0.8,crouch:0.8,lean:0.08,legBackX:-14,legFwdX:14,scaleY:0.94}],[14,{armBackReach:0.9,armReach:0.9,armUp:-0.8,crouch:0.8,lean:0.08,legBackX:-14,legFwdX:14,scaleY:0.94}],[34,{armBackReach:0.5,crouch:0.6,lean:0.3}],[55,{armReach:0.2,crouch:0.4,lean:0.1}]],
    dthrow: [[1,{armReach:0.5,armUp:0.4,crouch:0.4,lean:0.2}],[18,{armUp:0.8,crouch:0.5,lean:0.3}],[19,{armReach:0.5,armUp:-0.4,crouch:0.6,lean:0.5}],[36,{armReach:0.3,crouch:0.4,lean:0.3}],[54,{lean:0.1}]],
    dtilt: [[1,{armBackReach:0.6,armUp:-0.3,crouch:0.9,lean:0.7}],[3,{armBackReach:0.5,crouch:0.9,lean:0.7}],[5,{armBackReach:0.3,armBackUp:0.6,crouch:0.9,lean:0.8}],[6,{armReach:1,armUp:-0.8,crouch:0.9,lean:0.85}],[7,{armReach:1,armUp:-0.8,crouch:0.9,lean:0.85}],[15,{armReach:0.3,armUp:-0.3,crouch:0.8,lean:0.7}],[24,{armReach:0.2,crouch:0.7,lean:0.6}]],
    fair: [[1,{armBackUp:0.5,armUp:0.8,crouch:0.2,lean:0.1,legBackLift:4,legFwdLift:6}],[9,{armReach:-0.3,armUp:0.3,crouch:0.2,lean:0.25,legFwdX:6}],[17,{armReach:-0.2,armUp:-0.4,lean:0.1,legFwdLift:4}],[18,{armReach:0.5,armUp:1,lean:0.2,legBackLift:4,legFwdLift:4}],[19,{armReach:0.6,armUp:0.9,lean:0.25}],[20,{armReach:1,armUp:-0.3,lean:0.35,tumble:0.5}],[37,{armReach:0.5,lean:0.3,legBackLift:8,legFwdLift:8,tumble:1.6}],[55,{armReach:0.3,armUp:0.3,lean:0.1,legFwdLift:4}]],
    fsmash: [[1,{armReach:0.1,crouch:0.4,lean:0.1}],[11,{armBackReach:-0.4,armBackUp:0.7,armUp:0.4,crouch:0.3,lean:-0.1}],[21,{armReach:-0.5,armUp:-0.5,crouch:0.7,lean:0.6}],[22,{armBackReach:1.1,armReach:1.1,armUp:0,lean:0.9,legBackX:-8}],[23,{armBackReach:1.1,armReach:1.1,armUp:0,lean:0.9,legBackX:-8}],[38,{armBackReach:0.5,armReach:0.8,lean:0.4}],[54,{armReach:0.1,crouch:0.3,lean:0.1}]],
    ftilt: [[1,{armReach:-0.6,armUp:0.1,crouch:0.2,lean:0.1,legFwdX:4}],[3,{armReach:-0.5,lean:0.15,legFwdX:4}],[6,{armReach:-0.4,armUp:-0.4,lean:0.35,legFwdX:6}],[7,{armReach:1,armUp:-0.1,lean:0.5,legBackX:-6,legFwdX:8}],[8,{armReach:1,armUp:-0.1,lean:0.5,legBackX:-6,legFwdX:8}],[9,{armReach:1,armUp:-0.1,lean:0.5,legBackX:-6,legFwdX:8}],[21,{armReach:0.8,armUp:-0.1,lean:0.4,legFwdX:6}],[34,{armReach:0.1,crouch:0.2,lean:0.1}]],
    jab: [[1,{armReach:0.2,crouch:0.2,lean:0.15}],[2,{armReach:-0.4,lean:0.15}],[4,{armReach:-0.2,armUp:0.2,lean:0.15}],[5,{armBackUp:0.5,armReach:1,armUp:0,lean:0.2,legFwdX:4}],[6,{armBackUp:0.5,armReach:1,armUp:0,lean:0.2,legFwdX:4}],[15,{armReach:-0.2,armUp:0.3,lean:0.1}],[24,{armReach:0.1,lean:0.1}]],
    nair: [[1,{armBackReach:0.2,armReach:0.2,lean:0.05,legBackLift:4,legFwdLift:4}],[5,{armBackReach:0.3,armUp:0.6,lean:0.15,legFwdLift:6}],[9,{armBackReach:0.6,armReach:1,lean:0.5,legBackLift:4,legFwdLift:6}],[10,{armBackReach:1,armBackUp:0.1,armReach:1,armUp:0.1,lean:0.6,legBackLift:6,legFwdLift:6,scaleX:1.08}],[11,{armBackReach:1,armReach:1,lean:0.6,legBackLift:4,legFwdLift:8,scaleX:1.08}],[13,{armBackReach:0.8,armReach:0.8,lean:0.5,legBackLift:6,legFwdLift:6}],[25,{armBackUp:0.4,armUp:0.5,lean:0.3,legFwdLift:4}],[38,{armReach:0.2,lean:0.05,legFwdLift:4}]],
    neutralB: [[1,{armReach:-0.3,armUp:0.2,crouch:0.2,lean:0.15}],[9,{armBackReach:-0.5,armBackUp:0.8,crouch:0.2,lean:0.2}],[18,{armBackReach:-0.6,armBackUp:0.6,lean:0.3,legFwdX:6}],[19,{armReach:1,armUp:-0.1,lean:0.45,legBackX:-6,legFwdX:8}],[20,{armReach:1,armUp:-0.1,lean:0.45,legBackX:-6,legFwdX:8}],[41,{armReach:-0.2,armUp:0.3,lean:0.15}],[62,{armReach:0.1,lean:0.1}]],
    sideB: [[1,{armReach:0.2,crouch:0.3,lean:0.15}],[10,{crouch:0.5,lean:0.3}],[19,{armReach:0.3,crouch:0.5,lean:0.3}],[20,{armReach:0.6,armUp:0.4,crouch:0.2,lean:0.9,legBackX:-10}],[21,{armReach:0.6,armUp:0.4,crouch:0.2,lean:0.9,legBackX:-10}],[41,{armReach:0.6,crouch:0.5,lean:0.5}],[62,{armReach:0.1,crouch:0.3,lean:0.15}]],
    uair: [[1,{armReach:0.3,lean:0.2,legBackLift:6,legFwdLift:8}],[3,{armUp:0.2,lean:0.1,legBackLift:6,legFwdLift:8}],[5,{armBackUp:0.3,lean:-0.2,legBackLift:4,legFwdLift:8}],[6,{armBackUp:0.3,armUp:0.3,lean:-0.2,legBackLift:6,legFwdLift:6,scaleY:1.05}],[8,{armUp:0.2,lean:-0.15,legBackLift:6,legFwdLift:6}],[10,{armUp:0.1,lean:0.15,legBackLift:6,legFwdLift:6}],[23,{armReach:0.2,lean:0.3,legFwdLift:6}],[37,{lean:0.2,legBackLift:4,legFwdLift:6}]],
    upB: [[1,{armBackReach:0.4,armReach:0.4,crouch:0.3,lean:0.05}],[9,{crouch:0.3,lean:0.1}],[18,{armReach:1,armUp:0.2,lean:0.3,legFwdX:6}],[19,{armReach:1,armUp:0.2,lean:0.3}],[40,{armBackReach:1,armReach:1,armUp:0.1,lean:0.2,legBackLift:6,legFwdLift:6}],[62,{armBackReach:1,armReach:1,lean:0.2}],[83,{armBackUp:0.4,armUp:0.6,lean:0,legFwdLift:4}],[104,{armUp:0.2,crouch:0.2,lean:0.1}]],
    upBAir: [[1,{armBackReach:0.4,armReach:0.4,lean:0.05}],[3,{armReach:0.8,armUp:0.2,lean:0.2}],[4,{armReach:1,armUp:0.2,lean:0.3}],[23,{armBackReach:1,armReach:1,armUp:0.1,lean:0.2,legBackLift:6,legFwdLift:6}],[43,{armBackReach:1,armReach:1,lean:0.2}],[56,{armBackUp:0.3,armUp:0.5,lean:0}],[70,{armUp:0.2,lean:0.1}]],
    usmash: [[1,{armUp:0.3,crouch:0.4,lean:0.05}],[7,{armBackReach:0.6,armReach:0.6,armUp:-0.4,crouch:0.8,lean:0.1}],[13,{armBackReach:0.4,armBackUp:0.9,armReach:0.4,armUp:0.9,lean:-0.1,scaleY:1.03}],[14,{armBackUp:1,armReach:0.1,armUp:1,lean:-0.14,scaleY:1.06}],[15,{armBackUp:1,armReach:0.1,armUp:1,lean:-0.14,scaleY:1.06}],[32,{armBackUp:0.3,armUp:0.4,crouch:0.2,lean:0}],[49,{armUp:0.2,crouch:0.3,lean:0.1}]],
    uthrow: [[1,{armReach:0.5,crouch:0.4,lean:0.2}],[13,{armUp:0.5,crouch:0.5,lean:0.1}],[14,{armUp:1,crouch:0.3,lean:-0.1}],[28,{armUp:0.6,lean:0}],[43,{lean:0.1}]],
    utilt: [[1,{armReach:0.8,armUp:-0.5,crouch:0.3,lean:0.4,legFwdX:6}],[2,{armReach:0.6,armUp:-0.6,crouch:0.3,lean:0.45}],[4,{armReach:0.6,armUp:-0.6,crouch:0.3,lean:0.45}],[5,{armReach:0.6,armUp:0.6,crouch:0.2,lean:0.4}],[8,{armReach:0.3,armUp:1,crouch:0.2,lean:0.35}],[11,{armBackReach:0.5,armBackUp:0.6,crouch:0.3,lean:0.4}],[24,{armReach:0.3,armUp:-0.5,crouch:0.5,lean:0.5}],[38,{armReach:0.2,crouch:0.2,lean:0.2}]],
  },
  falcon: {
    bair: [[1,{armReach:0.3,lean:0,legFwdLift:4,legFwdX:4}],[5,{armBackReach:-0.3,lean:-0.05,legFwdLift:4,legFwdX:6}],[9,{armBackReach:-0.3,lean:-0.15,legFwdLift:2,legFwdX:6}],[10,{armBackReach:1,armBackUp:0.1,lean:-0.3,legFwdLift:-4,legFwdX:8}],[11,{armBackReach:1,armBackUp:0.1,lean:-0.25,legFwdLift:-4,legFwdX:8}],[23,{armReach:0.3,lean:-0.05,legFwdLift:4,legFwdX:6}],[35,{armReach:0.2,lean:0,legFwdX:4}]],
    bthrow: [[1,{armReach:0.6,crouch:0.3,lean:0.1}],[6,{armBackReach:0.2,armReach:0.4,crouch:0.3,lean:-0.1}],[11,{armReach:0.3,crouch:0.4,lean:0.2}],[12,{armBackReach:0.8,crouch:0.4,lean:-0.2,legBackX:-8}],[28,{armReach:0.3,lean:-0.3,legFwdLift:14,legFwdX:4,tumble:-2}],[45,{armReach:0.2,lean:0}]],
    dair: [[1,{armReach:0.2,lean:0.15,legFwdLift:4,legFwdX:4}],[8,{armUp:0.4,crouch:0.3,lean:0.1,legFwdLift:8,legFwdX:6}],[15,{armUp:0.7,crouch:0.2,lean:0.05,legFwdLift:2,legFwdX:4}],[16,{armUp:0.8,lean:0.05,legBackLift:-12,legFwdLift:-12,legFwdX:4}],[18,{armUp:0.8,lean:0.05,legBackLift:-12,legFwdLift:-12,legFwdX:4}],[31,{armUp:0.6,lean:0.1,legFwdLift:6,legFwdX:6}],[44,{armUp:0.2,lean:0.05,legFwdLift:4,legFwdX:4}]],
    dash: [[1,{armReach:0.3,crouch:0.3,lean:0.3}],[3,{armReach:0.2,crouch:0.5,lean:0.4}],[6,{armReach:0.2,crouch:0.6,lean:0.45,scaleY:0.95}],[7,{armReach:0.3,crouch:0.5,lean:0.5,legFwdX:8,scaleY:0.95}],[9,{armReach:0.3,crouch:0.5,lean:0.45,legFwdX:10,scaleY:0.95}],[21,{armReach:0.2,crouch:0.6,lean:0.3}],[34,{crouch:0.3,lean:0.1}]],
    downB: [[1,{armReach:0.2,crouch:0.5,lean:0.2}],[6,{armReach:0.2,crouch:0.5,lean:0.4}],[12,{armReach:0.1,crouch:0.5,lean:0.5,legFwdX:12}],[13,{armBackReach:-0.5,crouch:0.4,lean:0.5,legFwdLift:0,legFwdX:16}],[16,{armBackReach:-0.5,crouch:0.4,lean:0.5,legFwdLift:0,legFwdX:16}],[26,{crouch:0.5,lean:0.4,legFwdX:10}],[36,{crouch:0.4,lean:0.3}]],
    downBAir: [[1,{armReach:0.2,lean:0.2,legFwdLift:4,legFwdX:4}],[9,{armUp:0.5,lean:0.1,legFwdLift:6,legFwdX:6}],[13,{armUp:0.3,lean:0.3,legFwdLift:-6,legFwdX:8}],[14,{armUp:0.3,lean:0.35,legBackLift:-4,legFwdLift:-10,legFwdX:10}],[18,{armUp:0.3,lean:0.35,legBackLift:-4,legFwdLift:-10,legFwdX:10}],[27,{armUp:0.2,lean:0.3,legFwdLift:-6,legFwdX:8}]],
    dsmash: [[1,{armReach:0.2,crouch:0.5,lean:0.05}],[14,{lean:0.1,legFwdLift:10,legFwdX:6}],[19,{armReach:0.4,armUp:-0.3,crouch:0.6,lean:0.1,legFwdLift:10,legFwdX:16}],[28,{armBackReach:-0.2,crouch:0.6,lean:-0.05,legBackLift:8,legBackX:-8}],[29,{armUp:-0.3,crouch:0.6,lean:-0.08,legBackLift:4,legBackX:-16}],[39,{armReach:0.3,crouch:0.4,lean:0.05,legFwdX:8}],[48,{armReach:0.2,lean:0,legFwdX:4}]],
    dthrow: [[1,{armReach:0.5,crouch:0.5,lean:0.1}],[11,{armReach:0.4,armUp:0.8,crouch:0.3,lean:-0.05}],[18,{armReach:0.5,armUp:-0.3,crouch:0.5,lean:0.35}],[22,{armReach:0.3,crouch:0.6,lean:0.3}],[33,{armReach:0.2,crouch:0.4,lean:0.2}]],
    dtilt: [[1,{armReach:0.2,crouch:0.6,lean:-0.2,legFwdX:6}],[5,{armReach:0.2,crouch:0.7,lean:-0.3,legFwdLift:0,legFwdX:10}],[10,{armReach:0.1,crouch:0.8,lean:-0.35,legFwdLift:-2,legFwdX:14}],[11,{armBackReach:-0.3,crouch:0.8,lean:-0.4,legFwdLift:-4,legFwdX:20}],[12,{armBackReach:-0.3,crouch:0.8,lean:-0.4,legFwdLift:-4,legFwdX:20}],[23,{crouch:0.6,lean:-0.2,legFwdX:8}],[34,{crouch:0.3,lean:0,legFwdX:4}]],
    fair: [[1,{armBackReach:-0.3,armReach:-0.3,armUp:-0.2,lean:-0.14,legBackLift:10,legBackX:-8}],[7,{armBackReach:-0.3,armReach:-0.2,lean:-0.05,legFwdLift:8,legFwdX:4}],[13,{armBackReach:-0.3,armReach:-0.2,lean:0.2,legFwdLift:12,legFwdX:10}],[14,{armBackReach:-0.3,armReach:-0.3,armUp:-0.4,lean:0.5,legBackLift:2,legBackX:-10,legFwdLift:12,legFwdX:16,tumble:0.5}],[29,{armBackReach:-0.3,armReach:-0.2,armUp:-0.4,lean:0.4,legBackLift:2,legBackX:-10,legFwdLift:10,legFwdX:16,tumble:0.4}],[45,{armReach:0.2,lean:0.05,legFwdX:4}]],
    fsmash: [[1,{armReach:0.2,armUp:0.2,crouch:0.2,lean:0}],[9,{armReach:-0.9,armUp:-0.2,crouch:0.2,lean:-0.26,legBackX:-8}],[18,{armReach:-0.9,armUp:-0.2,crouch:0.3,lean:-0.25,legBackX:-8}],[19,{armReach:1.2,armUp:-0.3,lean:0.28,legFwdX:12}],[22,{armReach:1.2,armUp:-0.3,lean:0.28,legFwdX:12}],[40,{armReach:0.4,lean:0.1,legFwdX:8}],[59,{armReach:0.1,lean:0}]],
    fthrow: [[1,{armReach:0.6,crouch:0.4,lean:0.1}],[10,{armReach:0.5,crouch:0.4,lean:0.15}],[16,{armReach:1,crouch:0.2,lean:0.3}],[21,{armReach:0.6,crouch:0.2,lean:0.2}],[32,{armReach:0.1,lean:0.05}]],
    ftilt: [[1,{armReach:0.2,lean:0.05,legFwdX:6}],[3,{armReach:0.2,lean:0.15,legFwdLift:4,legFwdX:8}],[6,{armReach:0.2,lean:0.2,legFwdLift:8,legFwdX:8}],[7,{armBackReach:-0.4,armReach:0.4,lean:0.35,legBackX:-6,legFwdLift:2,legFwdX:20}],[10,{armBackReach:-0.4,armReach:0.4,lean:0.3,legBackX:-6,legFwdLift:2,legFwdX:20}],[19,{lean:0.15,legFwdLift:4,legFwdX:10}],[29,{lean:0.05,legFwdX:4}]],
    jab: [[1,{armReach:0.2,lean:0.05}],[2,{armReach:-0.2,lean:0}],[3,{armReach:1,armUp:0.1,lean:0.1}],[10,{armReach:0.4,lean:0.05}],[17,{armReach:0.1,lean:0}]],
    nair: [[1,{armReach:0.2,lean:0.05,legFwdX:4}],[3,{armReach:0.2,lean:0.1,legFwdLift:6,legFwdX:8}],[6,{armReach:0.2,lean:0.2,legFwdLift:6,legFwdX:10}],[7,{armReach:0.3,lean:0.35,legFwdLift:8,legFwdX:16}],[13,{armReach:0.4,lean:0.4,legFwdLift:12,legFwdX:14}],[15,{armReach:0.4,lean:0.4,legFwdLift:12,legFwdX:14}],[27,{armReach:0.2,lean:0.1,legFwdLift:6,legFwdX:8}],[39,{armReach:0.2,lean:0.05,legFwdX:4}]],
    neutralB: [[1,{armReach:0.2,armUp:0.2,lean:0}],[26,{armReach:-0.6,crouch:0.4,lean:-0.2}],[52,{armReach:-0.9,crouch:0.5,lean:-0.3}],[53,{armReach:1.2,armUp:-0.2,crouch:0.3,lean:0.5,legFwdX:14}],[57,{armReach:1.2,armUp:-0.2,crouch:0.3,lean:0.5,legFwdX:14}],[80,{armReach:0.6,lean:0.3,legFwdX:8}],[103,{armReach:0.1,lean:0}]],
    neutralBAir: [[1,{armReach:0.2,armUp:0.2,lean:0}],[26,{armReach:-0.6,crouch:0.3,lean:-0.2,legFwdLift:6,legFwdX:6}],[52,{armReach:-0.9,crouch:0.3,lean:-0.3,legFwdLift:8,legFwdX:6}],[53,{armReach:1.2,armUp:-0.2,lean:0.5,legBackLift:6,legBackX:-12,legFwdX:8}],[57,{armReach:1.2,armUp:-0.2,lean:0.5,legBackLift:6,legBackX:-12,legFwdX:8}],[80,{armReach:0.6,lean:0.3,legFwdX:8}],[103,{armReach:0.1,lean:0}]],
    sideB: [[1,{armReach:0.2,crouch:0.4,lean:0.1}],[5,{armReach:0.1,crouch:0.5,lean:0.3}],[9,{armReach:0.1,crouch:0.4,lean:0.5,legFwdX:12}],[10,{armReach:0.3,crouch:0.4,lean:0.5,legFwdX:12}],[16,{armReach:0.6,armUp:0.6,crouch:0.3,lean:0.1,legFwdX:8}],[17,{armReach:0.2,armUp:1,crouch:0.2,lean:-0.1,legFwdLift:4,legFwdX:8}],[48,{crouch:0.5,lean:0.3}],[71,{armReach:0.1,lean:0}]],
    sideBAir: [[1,{armReach:0.2,lean:0.1,legFwdX:4}],[11,{armReach:0.2,lean:0.3,legFwdLift:4,legFwdX:8}],[19,{armReach:0.3,lean:0.4,legFwdLift:4,legFwdX:8}],[22,{armReach:0.9,armUp:-0.6,lean:0.45,legBackLift:8,legBackX:-12}],[28,{armReach:0.9,armUp:-0.6,lean:0.45,legBackLift:8,legBackX:-12}],[35,{armReach:0.6,armUp:-0.3,lean:0.3,legBackLift:6,legBackX:-10}],[57,{armReach:0.3,lean:0.1,legFwdX:6}],[79,{armReach:0.1,lean:0}]],
    uair: [[1,{armReach:0.2,lean:0,legFwdLift:6,legFwdX:6}],[3,{armReach:0.2,lean:-0.05,legFwdLift:8,legFwdX:6}],[6,{lean:-0.3,legFwdLift:10,legFwdX:8,tumble:-0.3}],[7,{armUp:0.2,lean:-0.5,legBackLift:2,legFwdLift:20,legFwdX:6,tumble:-0.6}],[10,{armUp:0.2,lean:-0.4,legBackLift:4,legFwdLift:20,legFwdX:4,tumble:-0.5}],[20,{lean:-0.1,legFwdLift:10,legFwdX:6}],[31,{lean:0,legFwdX:4}]],
    upB: [[1,{armUp:-0.2,crouch:0.6,lean:0.08}],[7,{armBackUp:0.4,armUp:0.6,crouch:0.2,lean:0}],[14,{armBackUp:0.8,armReach:0.3,armUp:1,lean:-0.04,legBackLift:4,legFwdLift:4,scaleY:1.1}],[22,{armBackUp:0.8,armReach:0.3,armUp:1,lean:-0.04,legBackLift:4,legFwdLift:4,scaleY:1.1}],[30,{armBackUp:0.8,armReach:0.3,armUp:1,lean:-0.04,legBackLift:4,legFwdLift:4,scaleY:1.1}],[44,{armBackUp:0.4,armUp:0.6,lean:-0.2,legFwdLift:10,legFwdX:4,tumble:-1.5}],[66,{armUp:0.3,crouch:0.3,lean:0}]],
    usmash: [[1,{armReach:0.2,crouch:0.3,lean:0.05}],[11,{armUp:0.3,crouch:0.5,lean:0.05,legBackX:-6}],[21,{armUp:0.2,crouch:0.2,lean:-0.15,legFwdLift:18,legFwdX:6}],[22,{armUp:0.2,lean:-0.25,legBackLift:6,legFwdLift:16,legFwdX:12,scaleY:1.06}],[28,{armUp:0.2,lean:-0.06,legBackLift:14,legFwdLift:18,legFwdX:4,scaleY:1.05}],[29,{armUp:0.2,lean:-0.06,legBackLift:14,legFwdLift:20,legFwdX:2,scaleY:1.05}],[37,{crouch:0.6,lean:0.1}],[45,{crouch:0.3,lean:0.05}]],
    uthrow: [[1,{armReach:0.5,crouch:0.5,lean:0.1}],[8,{armReach:0.4,armUp:0.5,crouch:0.3,lean:-0.05}],[12,{armReach:0.3,armUp:1,crouch:0.2,lean:-0.1}],[16,{armReach:0.2,armUp:1,crouch:0.2,lean:-0.05}],[24,{armReach:0.3,armUp:0.6,crouch:0.3,lean:0}],[37,{armReach:0.2,lean:0.05}]],
    utilt: [[1,{armReach:0.2,lean:0.05,legFwdX:6}],[7,{armUp:0.3,lean:-0.15,legFwdLift:14,legFwdX:4}],[13,{armUp:0.3,lean:-0.25,legFwdLift:18,legFwdX:4}],[14,{armUp:0.3,lean:-0.35,legBackLift:2,legFwdLift:20,legFwdX:2}],[17,{armUp:0.2,lean:-0.15,legFwdLift:12,legFwdX:10}],[26,{lean:0.1,legFwdLift:4,legFwdX:8}],[36,{lean:0.05,legFwdX:4}]],
  },
  fox: {
    bair: [[1,{armBackReach:0.3,armReach:0.3,lean:0,legFwdLift:6,legFwdX:4}],[4,{armReach:0.2,lean:-0.05,legBackLift:6,legBackX:-8}],[8,{lean:-0.06,legBackLift:6,legBackX:-12}],[9,{lean:-0.08,legBackLift:8,legBackX:-18}],[11,{lean:-0.08,legBackLift:8,legBackX:-18}],[29,{lean:0.1,legFwdLift:4,legFwdX:6}],[48,{lean:0.02,legFwdLift:6,legFwdX:4}]],
    bthrow: [[10,{armReach:0.8,crouch:0.3,lean:0.05}],[16,{armReach:1,armUp:0.3,crouch:0.4,lean:0.1}],[32,{armReach:0.3,crouch:0.4,lean:0.05}],[49,{crouch:0.3,lean:0.02,legFwdLift:4,legFwdX:4}]],
    dair: [[1,{lean:0.02,legFwdLift:6,legFwdX:4}],[2,{lean:0.08,legFwdLift:4,legFwdX:6}],[4,{lean:0.1,legFwdLift:-4,legFwdX:6,scaleY:1.02}],[5,{lean:0.1,legFwdLift:-8,legFwdX:6,scaleY:1.06}],[14,{lean:0.1,legFwdLift:-8,legFwdX:6,scaleY:1.06}],[23,{lean:0.12,legFwdLift:-8,legFwdX:6,scaleY:1.06}],[36,{lean:0.05,legFwdLift:4,legFwdX:8}],[49,{lean:0.02,legFwdLift:6,legFwdX:4}]],
    dash: [[1,{armReach:0.4,lean:0.2,legFwdLift:6,legFwdX:14}],[2,{crouch:0.5,lean:0.25,scaleY:0.9}],[3,{crouch:0.5,lean:0.25,scaleY:0.9}],[4,{armReach:0.4,lean:0.2,legFwdLift:6,legFwdX:14}],[7,{armReach:0.4,lean:0.2,legFwdLift:6,legFwdX:14}],[19,{lean:0.1,legFwdLift:4,legFwdX:8}],[31,{lean:0.02,legFwdLift:4,legFwdX:4}]],
    dsmash: [[1,{lean:0.02,legFwdLift:4,legFwdX:4}],[3,{lean:0.05,legFwdLift:4,legFwdX:6}],[5,{crouch:0.65,lean:0.02,legBackX:-6,legFwdX:6,scaleY:0.95}],[6,{crouch:0.65,lean:0.02,legBackX:-16,legFwdLift:2,legFwdX:16,scaleY:0.95}],[7,{crouch:0.65,lean:0.02,legBackX:-16,legFwdLift:2,legFwdX:16,scaleY:0.95}],[29,{crouch:0.6,lean:0.02,legBackX:-6,legFwdX:6,scaleY:0.95}],[52,{lean:0.02,legFwdLift:4,legFwdX:4}]],
    dthrow: [[34,{crouch:0.6,lean:0.2,legFwdX:8,scaleY:0.95}],[36,{crouch:0.5,lean:0.1,legBackX:-10,legFwdX:12}],[54,{crouch:0.4,lean:0.05,legFwdLift:4,legFwdX:6}]],
    dtilt: [[1,{crouch:0.6,lean:0.08,legFwdLift:2,legFwdX:10}],[3,{crouch:0.6,lean:0.08,legFwdLift:2,legFwdX:8}],[6,{crouch:0.6,lean:0.1,legFwdLift:6,legFwdX:8}],[7,{crouch:0.6,lean:0.12,legFwdLift:2,legFwdX:14}],[8,{crouch:0.6,lean:0.12,legFwdLift:2,legFwdX:14}],[17,{crouch:0.6,lean:0.08,legFwdLift:2,legFwdX:6}],[27,{crouch:0.5,lean:0.05,legFwdLift:2,legFwdX:6}]],
    fair: [[1,{lean:0.05,legFwdLift:6,legFwdX:4}],[3,{lean:0.06,legFwdLift:12,legFwdX:6}],[6,{lean:0.1,legFwdLift:6,legFwdX:12}],[7,{armReach:0.4,lean:0.12,legFwdLift:8,legFwdX:18}],[17,{armReach:0.4,lean:0.12,legFwdLift:6,legFwdX:18}],[27,{armReach:0.4,lean:0.14,legFwdLift:4,legFwdX:18}],[35,{lean:0.06,legFwdLift:4,legFwdX:8}],[43,{lean:0.02,legFwdLift:6,legFwdX:4}]],
    fsmash: [[1,{lean:0.02,legFwdLift:4,legFwdX:4}],[6,{armBackReach:-0.2,crouch:0.5,lean:0.1,legFwdLift:4}],[12,{crouch:0.7,lean:0.1,scaleY:0.9}],[13,{armReach:0.3,lean:0.18,legFwdLift:10,legFwdX:18,scaleY:1.04,tumble:1.2}],[14,{armReach:0.3,lean:0.18,legFwdLift:10,legFwdX:18,scaleY:1.04,tumble:1.5}],[29,{lean:0.1,legFwdLift:12,legFwdX:8}],[45,{crouch:0.3,lean:0.02,legFwdLift:4,legFwdX:4}]],
    fthrow: [[1,{armReach:0.6,crouch:0.3,lean:0.1}],[11,{armReach:0.8,crouch:0.3,lean:0.15,legFwdX:10}],[22,{armBackReach:0.5,armReach:0.5,lean:0.1,legBackX:-8,legFwdX:10}],[33,{lean:0.02,legFwdLift:4,legFwdX:4}]],
    ftilt: [[1,{armReach:0.3,crouch:0.3,lean:0.06}],[3,{crouch:0.3,lean:0.1,legFwdLift:10,legFwdX:6}],[5,{armReach:0.4,lean:0.12,legFwdLift:10,legFwdX:10}],[6,{armReach:0.4,lean:0.12,legFwdLift:6,legFwdX:16}],[8,{armReach:0.4,lean:0.12,legFwdLift:6,legFwdX:16}],[15,{lean:0.06,legFwdLift:4,legFwdX:6}],[23,{crouch:0.3,lean:0.02,legFwdLift:4,legFwdX:4}]],
    getupAttack: [[1,{crouch:0.9,scaleY:0.85}],[8,{crouch:0.7,scaleY:0.9}],[15,{crouch:0.6,lean:0.1,scaleY:0.9}],[16,{crouch:0.7,lean:0.15,legFwdLift:2,legFwdX:14}],[30,{crouch:0.5,lean:0.1}]],
    jab: [[1,{armReach:0.2,crouch:0.2,lean:0.1}],[2,{armReach:1,armUp:0.1,lean:0.12,legFwdX:6}],[9,{armReach:0.2,lean:0.1}],[17,{lean:0.02,legFwdLift:4,legFwdX:4}]],
    nair: [[1,{armReach:0.2,lean:0.02,legFwdLift:10,legFwdX:4}],[3,{armReach:0.2,lean:0.05,legFwdLift:10,legFwdX:6}],[4,{armReach:0.2,lean:0.08,legFwdLift:8,legFwdX:16}],[6,{armReach:0.2,lean:0.08,legFwdLift:8,legFwdX:16}],[22,{armReach:0.2,lean:0.06,legFwdLift:4,legFwdX:16}],[30,{lean:0.05,legFwdLift:4,legFwdX:8}],[38,{lean:0.02,legFwdLift:6,legFwdX:4}]],
    neutralB: [[1,{armReach:1,armUp:0,crouch:0.2,lean:0.08}],[12,{armReach:1,armUp:0,crouch:0.2,lean:0.08}],[24,{armReach:1,armUp:0,crouch:0.2,lean:0.08}],[36,{armReach:0.5,lean:0.05}]],
    sideB: [[1,{armReach:0.8,lean:0.18,legFwdX:10}],[10,{armReach:0.8,lean:0.35,legFwdX:14,scaleY:0.95}],[20,{armReach:0.8,lean:0.3,legFwdX:12}]],
    uair: [[1,{lean:0.02,legFwdLift:6,legFwdX:4}],[4,{crouch:0.6,lean:-0.05,legFwdLift:8,legFwdX:4,scaleY:0.95}],[8,{armUp:0.5,crouch:0.6,lean:-0.08,legFwdLift:8}],[9,{armUp:0.9,lean:-0.16,legFwdLift:16,legFwdX:6,scaleY:1.06}],[11,{lean:-0.16,legFwdLift:16,legFwdX:6,scaleY:1.06,tumble:2.6}],[13,{armUp:0.9,lean:-0.16,legFwdLift:16,legFwdX:6,scaleY:1.06}],[24,{lean:0,legFwdLift:6,legFwdX:8}],[35,{lean:0.02,legFwdLift:6,legFwdX:4}]],
    upB: [[1,{crouch:0.2,lean:0.05,legFwdLift:4,legFwdX:4}],[10,{armUp:0.3,crouch:0.6,lean:0.05,scaleY:0.96}],[19,{armUp:0.3,crouch:0.6,lean:-0.1,scaleY:0.96}],[20,{armBackReach:-0.4,armReach:-0.4,crouch:0.7,scaleY:0.9}],[33,{lean:0.6,legBackLift:8,legFwdLift:8,scaleY:0.9}],[46,{armReach:0.4,lean:0.8,legBackLift:8,legFwdLift:8,scaleY:0.95}],[66,{lean:0.7,legBackLift:6,legFwdLift:6,scaleY:0.95}],[87,{armReach:0.5,armUp:0.5,lean:0.3,legFwdLift:8,legFwdX:8}]],
    usmash: [[1,{crouch:0.7,lean:0.05,legFwdLift:4,legFwdX:4}],[4,{crouch:0.4,lean:0.15,legFwdLift:6,legFwdX:8}],[7,{lean:-0.1,legFwdLift:12,legFwdX:8,tumble:1.2}],[8,{armUp:0.3,lean:-0.16,legFwdLift:18,legFwdX:8,scaleY:1.05,tumble:1.8}],[9,{armUp:0.3,lean:-0.16,legFwdLift:18,legFwdX:8,scaleY:1.05,tumble:2.6}],[32,{armReach:0.3,armUp:-0.5,crouch:0.7,lean:0.15,scaleY:0.95}],[55,{lean:0.02,legFwdLift:4,legFwdX:4}]],
    uthrow: [[7,{armReach:0.4,armUp:0.8,crouch:0.3,lean:-0.05}],[16,{armReach:0.3,armUp:0.9,crouch:0.3,lean:-0.05}],[32,{armUp:0.6,crouch:0.3,lean:0}],[49,{lean:0.02,legFwdLift:4,legFwdX:4}]],
    utilt: [[1,{crouch:0.7,lean:0.05,legFwdLift:4,legFwdX:4}],[2,{crouch:0.7,lean:0,legFwdLift:8,legFwdX:4}],[3,{armUp:0.6,lean:-0.08,legFwdLift:14,legFwdX:6}],[5,{armUp:0.6,lean:-0.08,legFwdLift:14,legFwdX:6}],[7,{armUp:0.5,lean:-0.05,legFwdLift:12,legFwdX:4}],[17,{crouch:0.4,lean:0.2,legBackLift:14,legBackX:-10}],[27,{crouch:0.5,lean:0.02,legFwdLift:6,legFwdX:4}]],
  },
  ganondorf: {
    bair: [[1,{armReach:0.3}],[5,{lean:0.05,legBackLift:10,legBackX:-8}],[9,{lean:0.1,legBackLift:12,legBackX:-12}],[10,{armBackReach:-0.3,lean:0.15,legBackLift:10,legBackX:-18}],[12,{armBackReach:-0.3,lean:0.15,legBackLift:10,legBackX:-18}],[23,{lean:0.05,legBackX:-6}],[35,{armReach:0.3}]],
    bthrow: [[1,{armReach:0.8,crouch:0.2,lean:0.1}],[6,{armReach:0.6,armUp:0.6,lean:-0.05}],[11,{armReach:0.4,armUp:1,lean:-0.1}],[12,{armUp:0.5,lean:0.2,legBackLift:12,legBackX:-14}],[13,{armUp:0.5,lean:0.2,legBackLift:12,legBackX:-14}],[31,{lean:0.1,legBackLift:10,legBackX:-8}],[49,{armReach:0.3}]],
    dair: [[1,{crouch:0.3,lean:0.1,legFwdLift:6}],[8,{lean:0.15,legBackLift:4,legFwdLift:14}],[15,{lean:0.1,legBackLift:-4,legFwdLift:-6}],[16,{lean:0.14,legBackLift:-8,legFwdLift:-10,legFwdX:8,scaleY:1.06}],[18,{lean:0.14,legBackLift:-8,legFwdLift:-10,legFwdX:8,scaleY:1.06}],[31,{lean:0.05,legFwdLift:4}],[44,{armReach:0.3}]],
    dash: [[1,{crouch:0.5,lean:0.25}],[5,{crouch:0.4,lean:0.3}],[9,{lean:0.45,legFwdX:10,scaleX:1.1}],[10,{armReach:0.6,lean:0.5,legBackX:-10,legFwdX:14,scaleX:1.15}],[12,{armReach:0.6,lean:0.5,legBackX:-10,legFwdX:14,scaleX:1.15}],[24,{crouch:0.4,lean:0.15}],[37,{crouch:0.2}]],
    downB: [[1,{armReach:0.4,lean:0.3,legFwdX:10}],[13,{lean:0.4,legFwdX:12,scaleX:1.05}],[15,{lean:0.45,legFwdLift:6,legFwdX:10}],[16,{lean:0.5,legFwdLift:-6,legFwdX:16,scaleX:1.1}],[26,{lean:0.5,legFwdLift:-6,legFwdX:16,scaleX:1.1}],[39,{lean:0.5,legFwdX:14,scaleX:1.15}]],
    downBAir: [[1,{armBackReach:0.6,armReach:0.6}],[8,{lean:-0.1,legFwdLift:10}],[15,{lean:-0.15,legFwdLift:-4,legFwdX:6}],[16,{lean:-0.2,legBackLift:-6,legFwdLift:-10,legFwdX:8,scaleY:1.05}],[17,{lean:-0.2,legBackLift:-6,legFwdLift:-10,legFwdX:8,scaleY:1.05}],[23,{lean:-0.2,legBackLift:-6,legFwdLift:-10,legFwdX:8,scaleY:1.05}],[30,{lean:-0.2,legBackLift:-6,legFwdLift:-10,legFwdX:8,scaleY:1.05}]],
    dsmash: [[1,{armReach:0.5,lean:0.05,legBackX:-6,legFwdX:6}],[7,{crouch:0.5,lean:0.1}],[14,{crouch:0.4,lean:0.3,legFwdX:10}],[15,{crouch:0.3,lean:0.5,legFwdLift:4,legFwdX:18,scaleX:1.15}],[26,{crouch:0.3,lean:0.5,legFwdX:16,scaleX:1.15}],[35,{crouch:0.3,lean:-0.4,legBackLift:4,legBackX:-18,scaleX:1.15}],[38,{crouch:0.3,lean:-0.4,legBackLift:4,legBackX:-18,scaleX:1.15}],[48,{crouch:0.5,lean:0.1}],[59,{crouch:0.3}]],
    dthrow: [[1,{armReach:0.8,crouch:0.2,lean:0.1}],[13,{armReach:0.4,armUp:1,lean:-0.1,scaleY:1.04}],[23,{armReach:0.8,armUp:-0.3,crouch:0.3,lean:0.3,legFwdX:8}],[26,{armReach:0.6,crouch:0.4,lean:0.3}],[39,{armReach:0.4,lean:0.1}]],
    dtilt: [[1,{lean:-0.1,legFwdLift:10}],[5,{lean:-0.15,legFwdLift:8}],[9,{lean:-0.2,legFwdLift:6,legFwdX:12}],[10,{armReach:0.3,lean:-0.25,legFwdLift:6,legFwdX:18}],[12,{armReach:0.3,lean:-0.25,legFwdLift:6,legFwdX:18}],[23,{lean:-0.1,legFwdX:8}],[35,{armReach:0.3}]],
    fair: [[1,{armReach:0.4}],[7,{armBackReach:0.5,armReach:0.2,lean:-0.05}],[13,{armReach:0.6,armUp:0.5,lean:0.1}],[14,{armReach:1,armUp:0.3,lean:0.2,legFwdX:8}],[16,{armReach:1,armUp:-0.3,lean:0.2,legFwdX:8}],[19,{armReach:1,armUp:-0.6,lean:0.2,legFwdX:6}],[31,{armReach:0.4,lean:0.05}],[44,{armReach:0.3}]],
    fsmash: [[1,{armReach:0.6,lean:0.05}],[15,{armBackUp:0.8,armReach:-0.3,armUp:1,crouch:0.2,lean:-0.16}],[28,{armReach:-0.2,armUp:1,lean:-0.1}],[29,{armReach:1.1,armUp:-0.5,lean:0.26,legFwdX:10}],[30,{armReach:1.1,armUp:-0.8,lean:0.26,legFwdX:10}],[31,{armReach:1,armUp:-0.8,lean:0.25}],[50,{armReach:0.4,lean:0.1}],[69,{armReach:0.3}]],
    fthrow: [[1,{armReach:0.8,lean:0.1}],[5,{armReach:0.6,lean:-0.05}],[10,{armReach:0.6,armUp:0.5,lean:0}],[11,{armReach:1,armUp:0.3,lean:0.2,legFwdX:6}],[12,{armReach:1,armUp:0.3,lean:0.2,legFwdX:6}],[25,{armReach:0.3,armUp:0.6,lean:0}],[39,{armReach:0.3}]],
    ftilt: [[1,{armReach:0.3}],[5,{lean:-0.05,legFwdLift:12,legFwdX:6}],[9,{lean:-0.1,legFwdLift:8,legFwdX:12}],[10,{armReach:0.3,lean:-0.15,legFwdLift:6,legFwdX:18}],[12,{armReach:0.3,lean:-0.15,legFwdLift:6,legFwdX:18}],[25,{lean:-0.05,legFwdX:8}],[39,{armReach:0.3}]],
    jab: [[1,{armBackReach:0.5,armReach:0.5}],[3,{armReach:0.3,lean:0.05}],[6,{armReach:0.7,lean:0.08}],[7,{armReach:1,armUp:0.1,lean:0.08}],[8,{armReach:1,armUp:0.1,lean:0.08}],[17,{armReach:0.4,lean:0.05}],[26,{armReach:0.3}]],
    nair: [[1,{armBackReach:0.6,armReach:0.6,legBackX:-6,legFwdX:6}],[3,{armReach:0.5,lean:-0.05,legBackLift:6,legBackX:-10}],[6,{lean:0.1,legFwdLift:10,legFwdX:8}],[7,{armReach:0.5,lean:0.14,legFwdLift:4,legFwdX:14}],[12,{lean:0.14,legFwdLift:10,legFwdX:16}],[18,{armReach:0.5,lean:0.14,legFwdLift:10,legFwdX:16}],[29,{lean:0.05,legFwdX:8}],[40,{armReach:0.3}]],
    neutralB: [[1,{armReach:0.2,armUp:1,lean:-0.05,scaleY:1.04}],[35,{armReach:0.2,armUp:1,lean:-0.05}],[69,{armReach:0.8,armUp:0.5,lean:0.1}],[70,{armReach:0.9,armUp:0.1,lean:0.12}],[73,{armReach:0.9,armUp:0.1,lean:0.12}],[95,{armReach:0.4,lean:0.05}],[117,{armReach:0.3}]],
    neutralBAir: [[1,{armReach:0.2,armUp:1,lean:-0.05,scaleY:1.04}],[35,{armReach:0.2,armUp:1,lean:-0.05}],[69,{armReach:0.8,armUp:0.5,lean:0.1}],[70,{armReach:0.9,armUp:0.1,lean:0.12}],[73,{armReach:0.9,armUp:0.1,lean:0.12}],[95,{armReach:0.4,lean:0.05}],[117,{armReach:0.3}]],
    sideB: [[1,{armReach:1,armUp:-0.3,lean:0.2,legFwdX:8}],[19,{armReach:1,armUp:-0.5,lean:0.35,legFwdX:10,scaleX:1.1}],[39,{armReach:0.8,crouch:0.3,lean:0.2}],[59,{armReach:0.5,lean:0.1}]],
    sideBAir: [[1,{armBackReach:0.6,armReach:0.6}],[19,{armReach:1,armUp:-0.6,lean:0.3,scaleX:1.05}],[38,{armReach:0.8,crouch:0.4,lean:0.2}],[57,{armReach:0.5,lean:0.1}]],
    uair: [[1,{lean:-0.1,legFwdLift:8}],[4,{lean:-0.15,legFwdLift:14,scaleY:1.03}],[7,{lean:-0.2,legFwdLift:18,scaleY:1.05}],[8,{armBackUp:0.4,armUp:0.4,lean:-0.2,legFwdLift:18,legFwdX:4,scaleY:1.05}],[10,{armBackUp:0.4,armUp:0.4,lean:-0.2,legFwdLift:18,legFwdX:4,scaleY:1.05}],[21,{lean:-0.05,legFwdLift:8}],[33,{armReach:0.3}]],
    upB: [[1,{armReach:0.4,lean:0.05}],[17,{armReach:0.6,armUp:0.3,lean:0,scaleY:1.03}],[33,{armReach:0.5,armUp:0.8,lean:-0.05}],[34,{armBackUp:0.5,armReach:0.4,armUp:1,lean:-0.08,legFwdLift:6,scaleY:1.07}],[36,{armBackUp:0.5,armReach:0.4,armUp:1,lean:-0.08,legFwdLift:6,scaleY:1.07}],[50,{armReach:0.3,lean:0.1}],[65,{armReach:0.3,lean:0.1}]],
    usmash: [[1,{armReach:0.5,lean:0.05}],[10,{armReach:0.3,crouch:0.5,lean:0.1}],[19,{armReach:0.6,armUp:0.6,lean:0.1}],[20,{armReach:0.5,armUp:0.8,lean:0.15,scaleY:1.05}],[21,{armReach:0.3,armUp:1,lean:0.1,scaleY:1.07}],[22,{armUp:1,lean:-0.05,scaleY:1.07}],[41,{armReach:0.3,crouch:0.3}],[61,{armReach:0.3}]],
    uthrow: [[1,{armReach:0.8,lean:0.1}],[5,{armReach:0.2,armUp:1,lean:-0.05}],[10,{armReach:0.5,armUp:0.3,lean:0}],[11,{armReach:0.3,armUp:1,lean:-0.1,scaleY:1.05}],[12,{armReach:0.3,armUp:1,lean:-0.1,scaleY:1.05}],[27,{armReach:0.2,armUp:0.8,lean:-0.05}],[43,{armReach:0.3}]],
    utilt: [[1,{armReach:0.3,crouch:0.5,lean:0.05}],[30,{armReach:0.2,crouch:0.6,lean:0}],[59,{lean:-0.15,legFwdLift:14,scaleY:1.03}],[60,{armReach:0.3,lean:-0.2,legFwdLift:20,legFwdX:4,scaleY:1.08}],[63,{armReach:0.3,lean:-0.2,legFwdLift:20,legFwdX:4,scaleY:1.08}],[79,{lean:-0.05,legFwdLift:6}],[95,{armReach:0.3}]],
  },
  kazuya: {
    bair: [[1,{armReach:0.3,armUp:0.5,lean:0.1,legFwdLift:6}],[5,{armBackUp:0.5,armUp:1,lean:-0.05,legFwdLift:8}],[10,{armBackUp:0.4,armUp:0.8,lean:0,legFwdLift:10}],[11,{armBackReach:0.5,lean:0.1,legBackLift:8,legBackX:-18}],[14,{armBackReach:0.5,lean:0.1,legBackLift:8,legBackX:-18}],[18,{armBackReach:0.5,lean:0.1,legBackLift:8,legBackX:-18}],[31,{armUp:0.3,lean:0.05,legFwdLift:10}],[45,{armReach:0.4,armUp:0.3,lean:0.05}]],
    bthrow: [[46,{armReach:1,crouch:0.3,lean:0.25,legFwdX:10}],[60,{armReach:0.6,crouch:0.6,lean:0.3,legBackX:-6,legFwdX:10}],[83,{armReach:0.4,armUp:0.3,lean:0.05}]],
    dair: [[1,{armUp:0.2,crouch:0.4,lean:0.1,legFwdLift:8}],[8,{armUp:0.1,crouch:0.5,lean:0,legFwdLift:10,tumble:3.14}],[16,{armUp:0.1,lean:0,legFwdLift:12,tumble:2.5}],[17,{armUp:0.1,lean:0.1,legFwdLift:6,legFwdX:10,tumble:1.4}],[28,{armUp:0.1,lean:0.1,legFwdLift:6,legFwdX:12,tumble:1.4}],[39,{armUp:0.1,lean:0.1,legFwdLift:6,legFwdX:12,tumble:1.4}],[48,{armUp:0.2,crouch:0.4,lean:0.1,legFwdLift:8}],[57,{armReach:0.4,armUp:0.3,lean:0.05}]],
    dash: [[1,{armUp:0.2,crouch:0.4,lean:0.2,legFwdX:8}],[7,{armUp:0.2,lean:0.1,legFwdLift:10}],[14,{armUp:0.1,lean:0.1,legFwdLift:8,legFwdX:14}],[15,{armUp:0.1,lean:0.1,legFwdLift:8,legFwdX:18}],[17,{armUp:0.1,lean:0.1,legFwdLift:8,legFwdX:18}],[19,{armUp:0.1,lean:0.1,legFwdLift:8,legFwdX:18}],[33,{armUp:0.2,lean:0.1,legFwdLift:10}],[47,{armReach:0.4,armUp:0.3,lean:0.05}]],
    demonGodFist: [[1,{armReach:0.4,armUp:0.3,lean:0.1,legFwdX:6}],[8,{armUp:0.2,crouch:0.5,lean:0.2,legBackX:-8,legFwdX:10}],[15,{armReach:0.9,armUp:0.1,lean:0.2,legBackX:-10,legFwdX:14}],[16,{armReach:1,armUp:0.2,lean:0.2,legBackX:-10,legFwdX:14}],[19,{armReach:1,armUp:0.2,lean:0.2,legBackX:-10,legFwdX:14}],[22,{armReach:1,armUp:0.2,lean:0.2,legBackX:-10,legFwdX:14}],[44,{armReach:0.3,armUp:0.2,crouch:0.5,lean:0.15}],[66,{armReach:0.4,armUp:0.3,lean:0.05}]],
    demonGodFistAir: [[1,{armReach:0.4,armUp:0.3,lean:0.1,legFwdX:6}],[8,{armUp:0.2,crouch:0.4,lean:0.2,legBackX:-8,legFwdX:10}],[15,{armReach:0.9,armUp:0.1,lean:0.2,legBackX:-10,legFwdX:14}],[16,{armReach:1,armUp:0.2,lean:0.2,legBackX:-10,legFwdX:14}],[19,{armReach:1,armUp:0.2,lean:0.2,legBackX:-10,legFwdX:14}],[22,{armReach:1,armUp:0.2,lean:0.2,legBackX:-10,legFwdX:14}],[45,{armReach:0.3,armUp:0.2,crouch:0.5,lean:0.15}],[68,{armReach:0.4,armUp:0.3,lean:0.05}]],
    downB: [[1,{armUp:0.2,crouch:0.6,lean:0.2,legBackX:-6,legFwdX:8}],[8,{armUp:0.2,crouch:0.7,lean:0.2,legBackX:-8,legFwdX:8}],[15,{armReach:0.3,armUp:0.9,crouch:0.3,lean:-0.05,legFwdLift:6}],[16,{armReach:0.2,armUp:1,lean:-0.08,legFwdLift:8,scaleY:1.05}],[17,{armReach:0.2,armUp:1,lean:-0.08,legFwdLift:8,scaleY:1.05}],[19,{armReach:0.2,armUp:1,lean:-0.08,legFwdLift:8,scaleY:1.05}],[34,{armUp:0.5,lean:-0.05,legFwdLift:8}],[49,{armReach:0.4,armUp:0.3,lean:0.05}]],
    dragonUppercut: [[1,{armUp:0.2,crouch:0.7,lean:0.25,legBackX:-8,legFwdX:10}],[7,{armUp:0.1,crouch:0.8,lean:0.3,legBackX:-10,legFwdX:12}],[14,{armUp:0.5,crouch:0.5,lean:0.15,legFwdX:10}],[15,{armReach:0.3,armUp:1,lean:-0.15,legBackLift:6,legBackX:-12,scaleY:1.05}],[16,{armReach:0.3,armUp:1,lean:-0.12,legBackLift:8,legBackX:-12,scaleY:1.05}],[17,{armReach:0.3,armUp:0.9,lean:-0.1,legBackX:-10,scaleY:1.03}],[32,{armReach:0.4,armUp:0.3,lean:0.05}],[47,{armReach:0.4,armUp:0.3,lean:0.05}]],
    dsmash: [[1,{armBackReach:0.5,armReach:0.5,armUp:0.3,crouch:0.2,lean:0.1,legBackX:-6,legFwdX:6}],[8,{armBackReach:0.4,armReach:0.4,armUp:0.8,crouch:0.4,lean:0.05}],[16,{armReach:0.5,armUp:0.8,crouch:0.8,lean:0.25,legBackX:-8,legFwdX:8}],[17,{armReach:0.9,armUp:-0.7,crouch:0.8,lean:0.25}],[18,{armReach:0.9,armUp:-0.7,crouch:0.8,lean:0.25}],[19,{armReach:0.9,armUp:-0.7,crouch:0.8,lean:0.25}],[32,{armReach:0.4,armUp:0.2,crouch:0.7,lean:0.2}],[46,{armReach:0.4,armUp:0.3,crouch:0.4,lean:0.1}]],
    dthrow: [[34,{armReach:0.9,crouch:0.3,lean:0.3,legFwdX:10}],[35,{armReach:0.5,armUp:0.5,lean:0.25}],[36,{armReach:0.3,armUp:0.6,lean:0.2,legFwdX:8}],[45,{armReach:0.4,armUp:0.3,lean:0.15}],[54,{armReach:0.4,armUp:0.3,lean:0.05}]],
    dtilt: [[1,{armReach:0.4,armUp:0.3,crouch:0.2,lean:0.1,legFwdX:6}],[8,{armReach:0.5,armUp:0.2,crouch:0.4,lean:0.1}],[15,{armReach:0.6,armUp:0.1,crouch:0.7,lean:0.15,legBackX:-6,legFwdX:8}],[16,{armReach:0.9,armUp:0.1,crouch:0.7,lean:0.15,legFwdLift:2,legFwdX:12}],[17,{armReach:0.9,armUp:0.1,crouch:0.7,lean:0.15,legFwdLift:2,legFwdX:12}],[18,{armReach:0.9,armUp:0.1,crouch:0.7,lean:0.15,legFwdLift:2,legFwdX:12}],[31,{armReach:0.4,armUp:0.2,crouch:0.6,lean:0.1}],[45,{armReach:0.4,armUp:0.3,crouch:0.2,lean:0.05}]],
    ewgf: [[1,{armReach:0.2,armUp:0.3,crouch:0.7,lean:0.2,legBackX:-8,legFwdX:10}],[4,{armReach:0.3,armUp:-0.2,crouch:0.8,lean:0.25,legBackX:-10,legFwdX:12}],[7,{armReach:0.2,armUp:0.5,crouch:0.6,lean:0.2,legFwdX:12}],[8,{armReach:0.4,armUp:1,crouch:0.3,lean:0.15,legBackX:-8,legFwdX:14}],[9,{armReach:0.5,armUp:1,crouch:0.2,lean:0.1,legFwdX:12}],[11,{armReach:0.4,armUp:0.9,lean:0.1}],[21,{armReach:0.4,armUp:0.3,lean:0.1,legFwdX:6}],[31,{armReach:0.4,armUp:0.3,lean:0.05}]],
    fair: [[1,{armReach:0.4,armUp:0.3,lean:0.1,legFwdLift:6}],[4,{armReach:0.3,armUp:0.2,lean:0.05,legFwdLift:12}],[7,{armReach:0.2,armUp:0.1,lean:-0.1,legFwdLift:14}],[8,{armBackReach:0.5,armUp:0.2,lean:0.14,legFwdLift:8,legFwdX:18,tumble:1.4}],[9,{armBackReach:0.5,armUp:0.2,lean:0.14,legFwdLift:8,legFwdX:18,tumble:1.4}],[19,{armUp:0.3,lean:0.1,legFwdLift:10}],[30,{armReach:0.4,armUp:0.3,lean:0.05}]],
    fsmash: [[1,{armReach:0.4,armUp:0.3,lean:0.1,legFwdX:6}],[12,{armUp:0.2,crouch:0.5,lean:0.2,legBackX:-8,legFwdX:10}],[24,{armReach:0.2,armUp:0.2,crouch:0.4,lean:0.25,legBackX:-10,legFwdX:14}],[25,{armReach:1.15,armUp:0.1,lean:0.26,legBackX:-10,legFwdX:16}],[26,{armReach:1.15,armUp:0.1,lean:0.26,legBackX:-10,legFwdX:16}],[46,{armReach:0.5,armUp:-0.1,lean:0.15,legFwdX:8}],[67,{armReach:0.4,armUp:0.3,lean:0.05}]],
    fthrow: [[11,{armReach:0.8,armUp:0.1,lean:0.2,legFwdX:8}],[26,{armReach:0.8,armUp:0,lean:0.3,legFwdX:8}],[41,{armReach:0.9,armUp:0,lean:0.3,legFwdX:8}],[58,{armReach:0.6,armUp:0.1,lean:0.15,legFwdX:6}],[75,{armReach:0.4,armUp:0.3,lean:0.05}]],
    ftilt: [[1,{armReach:0.4,armUp:0.3,crouch:0.2,lean:0.1,legBackX:-4,legFwdX:6}],[6,{armUp:0.3,crouch:0.3,lean:-0.1,legFwdLift:10}],[11,{armUp:0.2,lean:-0.12,legFwdLift:16,legFwdX:6}],[12,{armReach:0.3,armUp:0.2,lean:0.14,legFwdLift:8,legFwdX:18}],[14,{armReach:0.3,armUp:0.2,lean:0.14,legFwdLift:8,legFwdX:18}],[16,{armReach:0.3,armUp:0.2,lean:0.14,legFwdLift:8,legFwdX:18}],[28,{armUp:0.2,lean:0.1,legFwdLift:6}],[40,{armReach:0.4,armUp:0.3,lean:0.05}]],
    gatesOfHell: [[1,{armReach:1,armUp:0.1,crouch:0.3,lean:0.25,legBackX:-8,legFwdX:12}],[12,{armReach:1,armUp:0.1,crouch:0.3,lean:0.25,legBackX:-8,legFwdX:12}],[24,{armReach:1,armUp:0.1,crouch:0.3,lean:0.25,legBackX:-8,legFwdX:12}],[36,{armReach:0.8,armUp:0.2,lean:0.2,legBackX:-6,legFwdX:10}]],
    jab: [[1,{armReach:0.4,armUp:0.3,lean:0.1,legFwdX:6}],[3,{armReach:0.4,armUp:0.2,lean:0.1,legFwdX:8}],[5,{armReach:0.5,armUp:0.1,lean:0.1,legFwdX:8}],[6,{armReach:1,armUp:0.1,lean:0.12,legFwdX:8}],[7,{armReach:1,armUp:0.1,lean:0.12,legFwdX:8}],[14,{armReach:0.4,armUp:0.3,lean:0.1}],[22,{armReach:0.4,armUp:0.3,lean:0.05}]],
    nair: [[1,{armUp:0.2,crouch:0.4,lean:0.1,legBackLift:4,legFwdLift:8}],[4,{armReach:0.4,armUp:0,crouch:0.4,lean:0.12,legFwdLift:8}],[7,{armReach:0.6,armUp:-0.2,crouch:0.4,lean:0.14,legFwdLift:8}],[8,{armReach:1,armUp:-0.4,crouch:0.3,lean:0.14,legBackLift:6,legFwdLift:6}],[9,{armReach:1,armUp:-0.4,crouch:0.3,lean:0.14,legBackLift:6,legFwdLift:6}],[18,{armReach:0.3,armUp:-0.1,crouch:0.3,lean:0.1}],[28,{armUp:0.2,crouch:0.3,lean:0.1}]],
    neutralB: [[1,{armReach:0.4,armUp:0.3,lean:0.1,legFwdX:6}],[14,{armReach:0.3,armUp:0.3,crouch:0.4,lean:0.15}],[26,{armReach:0.5,armUp:0,lean:0.15,legFwdX:8}],[27,{armReach:1,armUp:0.1,lean:0.1,legFwdX:8}],[30,{armReach:1,armUp:0,lean:0.05}],[40,{armBackReach:0.5,armReach:0.5,lean:-0.05}],[54,{armBackReach:0.4,armReach:0.4,lean:0}],[82,{armReach:0.4,armUp:0.3,lean:0.05}]],
    // デビルフィスト (S-M10。近似。無出典 GIF。発生 16F・判定 F16-22・総 66F)。
    // F6-9 無敵。F16 に拳を突き出し、F22 まで保持してから引く。
    sideB: [[1,{armReach:0.4,armUp:0.3,lean:0.1,legFwdX:6}],[6,{armUp:0.2,crouch:0.4,lean:0.2,legBackX:-8,legFwdX:10}],[15,{armReach:0.7,armUp:0.1,lean:0.2,legBackX:-10,legFwdX:12}],[16,{armReach:1,armUp:0.1,lean:0.25,legBackX:-10,legFwdX:14}],[22,{armReach:1,armUp:0.1,lean:0.25,legBackX:-10,legFwdX:14}],[40,{armReach:0.3,armUp:0.2,crouch:0.4,lean:0.15}],[66,{armReach:0.4,armUp:0.3,lean:0.05}]],
    uair: [[1,{armUp:0.5,lean:-0.08,legFwdLift:14,legFwdX:4}],[2,{armUp:0.5,lean:-0.1,legFwdLift:16,legFwdX:4}],[3,{armUp:0.3,lean:-0.12,legFwdLift:18,legFwdX:6}],[4,{armUp:0.3,lean:-0.12,legFwdLift:20,legFwdX:4,scaleY:1.06}],[5,{lean:-0.12,legFwdLift:20,legFwdX:6,scaleY:1.06}],[6,{lean:-0.12,legFwdLift:18,legFwdX:8,scaleY:1.05}],[19,{armUp:0.4,crouch:0.3,lean:-0.1,legFwdLift:14}],[33,{armUp:0.3,lean:-0.05,legFwdLift:10}]],
    upB: [[1,{armReach:0.4,armUp:0.3,lean:0.1,legFwdX:6}],[6,{armReach:0.3,armUp:0.3,crouch:0.6,lean:0.1}],[11,{armReach:0.4,armUp:0.4,crouch:0.5,lean:0}],[12,{armBackReach:0.4,armBackUp:0.8,armReach:0.4,armUp:0.8,lean:-0.08,legFwdLift:6,scaleY:1.06}],[39,{armBackReach:0.4,armBackUp:0.8,armReach:0.4,armUp:0.8,lean:-0.08,legFwdLift:6,scaleY:1.06}],[66,{armReach:0.4,armUp:0.3,lean:0.05}]],
    usmash: [[1,{armBackUp:-0.3,armUp:-0.3,crouch:0.6,lean:0.1,legBackX:-8,legFwdX:6}],[6,{armUp:-0.2,crouch:0.7,lean:0.15,legBackX:-8,legFwdX:8}],[11,{armReach:0.2,armUp:0.8,crouch:0.6,lean:-0.1,legBackX:-8,legFwdX:10}],[12,{armReach:0.2,armUp:1,lean:-0.14,legBackX:-8,legFwdX:8,scaleY:1.05}],[13,{armReach:0.2,armUp:1,lean:-0.14,legBackX:-8,legFwdX:8,scaleY:1.05}],[17,{armReach:0.2,armUp:1,lean:-0.14,legBackX:-8,legFwdX:8,scaleY:1.05}],[30,{armReach:0.2,armUp:0.8,lean:-0.05,legFwdX:6}],[47,{armReach:0.4,armUp:0.3,lean:0.05}]],
    uthrow: [[14,{armReach:0.5,armUp:0.8,lean:-0.1,legBackX:-6,legFwdX:8}],[25,{armReach:0.3,armUp:0.3,lean:-0.1,legFwdX:6}],[40,{armBackReach:0.8,armReach:0.8,armUp:0.3,lean:-0.2,legBackX:-8,legFwdX:8}],[50,{armBackReach:0.7,armReach:0.7,armUp:0.2,lean:-0.18}],[65,{armReach:0.5,armUp:0.2,lean:-0.1}],[75,{armReach:0.4,armUp:0.3,lean:0.05}]],
    wgf: [[1,{armReach:0.2,armUp:0.3,crouch:0.7,lean:0.2,legBackX:-8,legFwdX:10}],[4,{armReach:0.3,armUp:-0.2,crouch:0.8,lean:0.25,legBackX:-10,legFwdX:12}],[7,{armReach:0.2,armUp:0.5,crouch:0.6,lean:0.2,legFwdX:12}],[8,{armReach:0.4,armUp:1,crouch:0.3,lean:0.15,legBackX:-8,legFwdX:14}],[9,{armReach:0.5,armUp:1,crouch:0.2,lean:0.1,legFwdX:12}],[11,{armReach:0.4,armUp:0.9,lean:0.1}],[23,{armReach:0.4,armUp:0.3,lean:0.1,legFwdX:6}],[35,{armReach:0.4,armUp:0.3,lean:0.05}]],
  },
  kirby: {
    bair: [[3,{lean:-0.05,legBackLift:6,legBackX:-8}],[5,{lean:-0.1,legBackLift:8,legBackX:-14}],[6,{armBackReach:0.5,lean:-0.12,legBackLift:10,legBackX:-18}],[8,{armBackReach:0.5,lean:-0.15,legBackLift:10,legBackX:-18}],[24,{crouch:0.2,lean:-0.05}]],
    bthrow: [[1,{crouch:0.3,lean:0.1}],[16,{crouch:0.2,lean:-0.1}],[32,{crouch:0.3,lean:-0.2}],[41,{armBackReach:1,lean:-0.2,legBackX:-8}],[49,{lean:-0.15}]],
    dair: [[9,{lean:0.5,legFwdLift:2,scaleY:0.98,tumble:0.8}],[17,{lean:0.05,legFwdLift:2,scaleY:0.98}],[18,{lean:0.1,legFwdLift:-10,legFwdX:4,scaleY:1.07}],[26,{lean:0.1,legFwdLift:-10,legFwdX:4,scaleY:1.07}],[34,{lean:0.1,legFwdLift:-10,legFwdX:4,scaleY:1.07}],[44,{lean:0.15,legFwdLift:-6,scaleY:1.02}]],
    dash: [[1,{lean:0.1}],[4,{crouch:0.3,lean:0.16,scaleY:0.95}],[8,{crouch:0.6,lean:0.2,scaleX:1.1,scaleY:0.85}],[9,{crouch:0.7,lean:0.2,legFwdLift:6,legFwdX:14,scaleX:1.1,scaleY:0.85}],[13,{crouch:0.7,lean:0.2,legFwdLift:6,legFwdX:14,scaleX:1.1,scaleY:0.85}],[17,{crouch:0.7,lean:0.2,legFwdLift:6,legFwdX:14,scaleX:1.1,scaleY:0.85}],[34,{crouch:0.4,lean:0.15,scaleY:0.95}]],
    dsmash: [[4,{crouch:0.7,lean:0.05,legBackX:-8,legFwdX:8}],[8,{crouch:0.75,lean:0.05,legBackX:-14,legFwdX:14,scaleX:1.1,scaleY:0.94}],[9,{crouch:0.75,lean:0.05,legBackX:-14,legFwdX:14,scaleX:1.1,scaleY:0.94}],[19,{crouch:0.75,lean:0.05,legBackX:-14,legFwdX:14,scaleX:1.1,scaleY:0.94}],[29,{crouch:0.5,lean:0.05}]],
    dthrow: [[26,{crouch:0.5,lean:0.15,legFwdLift:-6}],[52,{crouch:0.3,lean:0.1,scaleY:1.05}],[58,{armUp:0.3,lean:0.1,legFwdLift:8}],[79,{crouch:0.5,lean:0.15}]],
    dtilt: [[1,{crouch:0.9,scaleY:0.9}],[3,{crouch:0.9,scaleY:0.9}],[4,{crouch:0.8,legFwdLift:2,legFwdX:14}],[6,{crouch:0.8,legFwdLift:2,legFwdX:14}],[13,{crouch:0.8}],[20,{crouch:0.5}]],
    fair: [[1,{lean:0.05}],[5,{lean:0.08,legFwdLift:6,legFwdX:6}],[9,{lean:0.1,legFwdLift:8,legFwdX:12}],[10,{armReach:0.5,lean:0.12,legFwdLift:8,legFwdX:18}],[18,{armReach:0.5,lean:0.12,legFwdLift:8,legFwdX:18}],[27,{armReach:0.5,lean:0.15,legFwdLift:6,legFwdX:18}],[37,{lean:0.08,legFwdLift:2,legFwdX:8}]],
    fsmash: [[1,{lean:0.05}],[6,{armBackReach:-0.3,crouch:0.3,lean:-0.16,legBackX:-6}],[12,{lean:0.1,legFwdLift:6,legFwdX:10}],[13,{armReach:0.4,armUp:0.1,lean:0.18,legFwdLift:8,legFwdX:18}],[15,{armReach:0.4,armUp:0.1,lean:0.18,legFwdLift:8,legFwdX:18}],[31,{crouch:0.2,lean:0.05}]],
    fthrow: [[1,{crouch:0.3,lean:0.1}],[19,{crouch:0.2,lean:0.2}],[38,{crouch:0.3,lean:0.15}],[45,{armReach:1,lean:0.2,legFwdX:8}],[58,{lean:0.15}]],
    ftilt: [[2,{crouch:0.1,lean:0.08,legFwdX:4}],[4,{lean:0.1,legFwdLift:6,legFwdX:10}],[5,{armReach:0.6,lean:0.1,legFwdLift:6,legFwdX:16}],[8,{armReach:0.6,lean:0.1,legFwdLift:6,legFwdX:16}],[15,{lean:0.05,legFwdLift:2,legFwdX:6}]],
    getupAttack: [[1,{crouch:0.9,scaleY:0.85}],[15,{crouch:0.6,lean:0.1,scaleY:0.9}],[21,{crouch:0.7,lean:0.15,legFwdLift:2,legFwdX:14}],[30,{crouch:0.5,lean:0.1}]],
    jab: [[1,{armReach:0.3,lean:0.05}],[2,{armReach:0.8,armUp:0.1,lean:0.1,legFwdX:6}],[8,{lean:0.08}]],
    nair: [[1,{crouch:0.2,scaleY:0.98}],[4,{crouch:0.3,lean:0.3,scaleX:1.08,scaleY:0.94}],[7,{armBackReach:0.4,armReach:0.4,lean:0.5,legBackLift:6,legFwdLift:6,scaleX:1.1,scaleY:0.94}],[8,{armBackReach:0.8,armReach:0.8,legBackLift:10,legFwdLift:10,scaleX:1.1,scaleY:0.94}],[9,{armBackReach:0.8,armReach:0.8,legBackLift:10,legFwdLift:10,scaleX:1.1,scaleY:0.94,tumble:1.57}],[30,{armBackReach:0.6,armReach:0.6,bobY:-3,legBackLift:8,legFwdLift:8,scaleY:1.06}],[52,{crouch:0.2,lean:0.4,scaleY:0.96}]],
    neutralB: [[1,{lean:0.05}],[3,{crouch:0.2,lean:0.08}],[6,{crouch:0.3,lean:0.1}],[10,{armReach:1,armUp:0,crouch:0.2,lean:0.12}]],
    sideB: [[1,{crouch:0.2,lean:0.15}],[5,{crouch:0.3,lean:0.18}],[10,{crouch:0.2,lean:0.2,legFwdX:6}],[11,{armReach:1,armUp:0.2,lean:0.12}],[12,{armReach:1,armUp:0.2,lean:0.12}],[25,{lean:0.05}]],
    sideBAir: [[1,{lean:0.1}],[5,{lean:0.15,legFwdLift:4}],[10,{lean:0.2,legFwdX:6}],[11,{armReach:1,armUp:0.2,lean:0.12}],[18,{armReach:0.6,lean:0.1}],[26,{armReach:1,armUp:0.2,lean:0.12}],[40,{lean:0.05}]],
    uair: [[1,{crouch:0.2,lean:0.05,legFwdLift:6}],[4,{lean:0.4,legFwdLift:4,tumble:1}],[7,{armUp:0.3,lean:-0.1,legFwdLift:10}],[8,{armUp:0.4,lean:-0.18,legFwdLift:20,legFwdX:6,scaleY:1.04}],[10,{armUp:0.4,lean:-0.18,legFwdLift:20,legFwdX:6,scaleY:1.04,tumble:2.4}],[13,{armUp:0.3,lean:-0.15,legFwdLift:16,tumble:2.8}],[24,{lean:0.1}]],
    upB: [[1,{armReach:0.3,armUp:0.8,lean:-0.05}],[6,{armUp:1,lean:0.1,legFwdLift:4}],[12,{armReach:0.2,armUp:1,lean:-0.06,legFwdLift:4,scaleY:1.08}],[23,{armReach:0.2,armUp:1,lean:-0.06,legFwdLift:4,scaleY:1.08}],[38,{armUp:0.8,lean:0.2,legFwdLift:6}],[44,{armReach:0.3,armUp:0.6,lean:0.25,legFwdLift:2}],[50,{armUp:0.2,crouch:0.6,lean:0.1}],[58,{armReach:0.5,crouch:0.6,lean:0.12}]],
    usmash: [[1,{crouch:0.3,lean:0.05}],[6,{crouch:0.4,lean:0.05,legBackX:-4}],[11,{lean:-0.05,legFwdLift:8,legFwdX:4}],[12,{armUp:0.3,lean:-0.18,legFwdLift:20,legFwdX:6,scaleY:1.04}],[14,{armUp:0.3,lean:-0.18,legFwdLift:20,legFwdX:6,scaleY:1.04,tumble:2}],[17,{armUp:0.2,lean:-0.1,legFwdLift:16,tumble:2.6}],[31,{crouch:0.8,lean:0.05}]],
    uthrow: [[51,{armUp:0.5,lean:0.1,scaleY:1.08}]],
    utilt: [[1,{crouch:0.7,lean:0.1}],[2,{crouch:0.7,lean:0.1}],[3,{crouch:0.5,lean:0,legFwdLift:6}],[4,{armUp:0.4,lean:-0.06,legFwdLift:16,legFwdX:6}],[5,{armUp:0.4,lean:-0.1,legFwdLift:16,legFwdX:6}],[12,{crouch:0.3,lean:0.05,legFwdLift:6}],[20,{crouch:0.2,lean:0.1}]],
  },
  krool: {
    bair: [[1,{armBackUp:0.4,crouch:0.2,lean:0.1}],[9,{armBackReach:0.5,lean:-0.1}],[17,{armBackReach:0.3,armBackUp:1,lean:-0.2}],[18,{armBackReach:-1,armBackUp:0.3,lean:0.18,legBackLift:4,legBackX:-4}],[19,{armBackReach:-1,armBackUp:0,lean:0.2}],[20,{armBackReach:-1,armBackUp:-0.3,lean:0.2}],[34,{armReach:0.3,lean:0.1}],[49,{lean:0}]],
    bthrow: [[1,{armReach:0.5,crouch:0.3,lean:0.1}],[20,{armUp:0.6,lean:-0.1}],[31,{armBackReach:0.5,lean:-0.2}],[32,{armBackReach:1,armBackUp:0.4,lean:-0.2}],[41,{armBackReach:0.6,armUp:0.4,lean:-0.1}],[62,{armReach:0.2,lean:0}]],
    dair: [[1,{crouch:0.3,lean:0.3,legFwdLift:8}],[7,{armUp:0.5,lean:0.2}],[13,{armBackUp:0.8,armUp:1,lean:0,legFwdLift:4}],[14,{armBackUp:0.6,armUp:1,lean:0.08,legFwdLift:-10,legFwdX:4,scaleY:1.07}],[15,{armBackUp:0.6,armUp:1,lean:0.08,legFwdLift:-10,legFwdX:4,scaleY:1.07}],[38,{armBackUp:0.5,armUp:0.8,lean:0}],[61,{armUp:0.7,lean:0}]],
    dash: [[1,{armReach:0.3,crouch:0.3,lean:0.4,legFwdX:10}],[3,{crouch:0.6,lean:0.5,scaleY:0.9}],[6,{crouch:0.6,lean:0.5,scaleY:0.9}],[7,{armReach:0.3,crouch:0.5,lean:0.5,scaleY:0.95}],[10,{armReach:0.3,crouch:0.5,lean:0.5,scaleY:0.95}],[13,{armReach:0.3,crouch:0.5,lean:0.5,scaleY:0.95}],[36,{crouch:0.3,lean:0.2}],[60,{lean:0.05}]],
    downB: [[1,{armReach:0.8,armUp:0.1,lean:0.1}],[20,{armReach:0.3,crouch:0.3,lean:0.1}],[41,{armReach:0.3,crouch:0.2,lean:0.15}],[62,{armReach:0.2,lean:0.05}]],
    dsmash: [[1,{crouch:0.8,lean:0.2}],[11,{crouch:0.5,lean:-0.1,scaleY:1.05}],[21,{crouch:0.7,lean:0.8}],[22,{armUp:-0.5,crouch:0.85,lean:0.8,scaleX:1.12,scaleY:0.88}],[23,{armUp:-0.5,crouch:0.85,lean:0.8,scaleX:1.12,scaleY:0.88}],[24,{armUp:-0.5,crouch:0.85,lean:0.8,scaleX:1.12,scaleY:0.88}],[43,{crouch:0.7,lean:0.4}],[63,{crouch:0.2,lean:0.1}]],
    dthrow: [[1,{armReach:0.5,crouch:0.4,lean:0.1}],[24,{armUp:0.8,lean:-0.1}],[39,{armUp:0.6,crouch:0.5,lean:0.2}],[40,{armReach:0.5,armUp:-0.4,crouch:0.6,lean:0.5}],[48,{armReach:0.3,crouch:0.4,lean:0.3}],[73,{armReach:0.2,lean:0.1}]],
    dtilt: [[1,{armReach:0.2,lean:0.05}],[6,{armBackReach:0.5,lean:-0.1}],[12,{armBackReach:0.3,armBackUp:1,lean:-0.15}],[13,{armReach:0.9,armUp:-0.5,lean:0.15}],[27,{armReach:0.8,armUp:-0.4,lean:0.2}],[42,{armReach:0.2,lean:0}]],
    fair: [[1,{crouch:0.4,lean:0.2,legBackLift:6,legFwdLift:8}],[5,{lean:0.1,legFwdLift:10}],[10,{lean:-0.1,legBackLift:4,legFwdLift:10}],[11,{armBackReach:0.5,armBackUp:0.6,lean:-0.35,legBackLift:8,legBackX:-4,legFwdLift:10,legFwdX:14}],[18,{armBackReach:0.5,armBackUp:0.6,lean:-0.35,legFwdLift:10,legFwdX:14}],[36,{armReach:0.3,lean:0,legFwdLift:4}],[54,{armUp:0.4,lean:0}]],
    fsmash: [[1,{armReach:-0.3,armUp:0.3,crouch:0.3,lean:0.1}],[9,{armBackReach:-0.5,armBackUp:0.8,lean:-0.2}],[18,{armBackUp:0.6,crouch:0.3,lean:-0.25}],[19,{armReach:1.15,armUp:0.15,lean:0.24,legBackX:-10,legFwdX:14}],[20,{armReach:1.15,armUp:0.15,lean:0.24,legBackX:-10,legFwdX:14}],[21,{armReach:1.15,armUp:0.15,lean:0.24,legBackX:-10,legFwdX:14}],[41,{armReach:0.3,armUp:0.3,lean:0.1}],[61,{armReach:0.2,lean:0}]],
    fthrow: [[1,{armReach:0.5,crouch:0.3,lean:0.1}],[12,{armUp:0.6,lean:-0.1}],[24,{armReach:0.6,lean:0.2}],[28,{armReach:1,armUp:0.2,lean:0.3}],[32,{armReach:0.6,lean:0.2}],[39,{armReach:0.2,lean:0}]],
    ftilt: [[1,{armReach:0.2,lean:0.05}],[6,{armReach:1,armUp:0.4,lean:-0.1}],[11,{armReach:0.8,armUp:0.2,lean:0}],[12,{armReach:1,armUp:0.1,lean:0.12}],[13,{armReach:1,armUp:0.1,lean:0.12}],[27,{armReach:0.7,armUp:-0.2,lean:0.1}],[42,{armReach:0.2,lean:0}]],
    jab: [[1,{armReach:0.2,lean:0.05}],[2,{armReach:0.1,lean:0.05}],[3,{armReach:-0.2,lean:0.1}],[4,{armReach:1,armUp:0.1,lean:0.12}],[5,{armReach:1,armUp:0.1,lean:0.12}],[14,{armReach:0.2,lean:0}],[24,{armReach:0.2,lean:0}]],
    nair: [[1,{armReach:0.3,lean:0.05}],[3,{crouch:0.3,lean:0.1}],[5,{armReach:0.5,crouch:0.2,lean:-0.1}],[6,{armBackReach:0.5,armReach:0.6,lean:-0.15}],[7,{armBackReach:0.8,armReach:0.8,armUp:0.4,lean:-0.15,legFwdLift:4,scaleX:1.06}],[8,{armBackReach:0.8,armReach:0.8,armUp:0.4,lean:-0.15,legFwdLift:4,scaleX:1.06}],[26,{armBackUp:0.5,armUp:0.7,lean:-0.2}],[45,{armUp:0.5,lean:0}]],
    neutralB: [[1,{armReach:1,armUp:0,crouch:0.4,lean:0.15}],[5,{armReach:1,armUp:0,crouch:0.4,lean:0.15}],[10,{armReach:1,armUp:0,crouch:0.4,lean:0.15}],[15,{armReach:1,armUp:0,crouch:0.4,lean:0.15}]],
    sideB: [[1,{armReach:0.2,lean:0.05}],[14,{armBackReach:0.5,lean:-0.1}],[18,{armReach:1,armUp:0.2,lean:0.2}],[21,{armReach:1,lean:0.2}],[42,{armReach:0.9,lean:0.3}],[63,{armReach:0.2,lean:0.1}]],
    uair: [[1,{crouch:0.4,lean:0.2}],[3,{crouch:0.4,lean:0.2}],[6,{crouch:0.5,lean:0.9}],[7,{armUp:0.3,lean:-0.1,legFwdLift:8,scaleY:1.06}],[10,{armUp:0.2,lean:-0.15,legFwdLift:8}],[13,{armUp:0.2,lean:-0.1,legFwdLift:8}],[42,{armBackUp:0.8,armUp:0.8,lean:-0.3,legBackLift:4,legFwdLift:4}],[71,{armUp:0.6,lean:-0.2}]],
    usmash: [[1,{armUp:0.6,crouch:0.4,lean:0.1}],[3,{crouch:0.6,lean:0.3}],[5,{crouch:0.5,lean:0.2}],[6,{armUp:0.3,lean:-0.1,legFwdLift:10,scaleY:1.05}],[7,{armUp:0.3,lean:-0.1,legFwdLift:10,scaleY:1.05}],[9,{armUp:0.3,lean:-0.1,legFwdLift:10,scaleY:1.05}],[22,{crouch:0.8,lean:0.9,scaleY:0.9}],[40,{crouch:0.6,lean:0.9}],[71,{crouch:0.4,lean:0.2}]],
    uthrow: [[1,{armReach:0.5,crouch:0.4,lean:0.1}],[34,{armUp:0.8,lean:-0.1,legFwdLift:6}],[66,{armUp:0.9,lean:-0.1}],[67,{armUp:1,lean:-0.1}],[85,{armUp:0.6,lean:0}],[103,{armReach:0.2,lean:0}]],
    utilt: [[1,{crouch:0.3,lean:0.6}],[2,{crouch:0.3,lean:0.6}],[4,{armBackUp:0.3,armReach:-0.3,lean:0.2}],[5,{armReach:1,armUp:0.2,lean:0.15}],[6,{armReach:1,armUp:0.2,lean:0.15}],[21,{armReach:0.5,armUp:-0.2,lean:0.1}],[37,{armReach:0.2,lean:0}]],
  },
  link: {
    bair: [[1,{armReach:0.3,lean:0.1,legBackLift:6,legBackX:-8}],[5,{armBackReach:0.3,lean:0.15,legBackLift:10,legBackX:-14,legFwdX:4}],[6,{armBackReach:0.5,lean:0.2,legBackLift:8,legBackX:-18}],[11,{armBackReach:0.5,lean:0.15,legBackLift:6,legBackX:-16}],[15,{armBackReach:0.5,lean:0.2,legBackLift:10,legBackX:-18}],[17,{armBackReach:0.4,lean:0.15,legBackLift:8,legBackX:-14}],[23,{armBackReach:0.3,armUp:0.5,lean:0.05,legBackLift:4,legBackX:-8}],[30,{armReach:0.2,armUp:0.8,lean:-0.05,legFwdX:4}]],
    bthrow: [[14,{armBackReach:1,armUp:0,lean:-0.15,legBackX:-10}],[24,{armBackReach:0.6,armUp:0.1,lean:-0.05}],[34,{armReach:0.3,armUp:0.2,lean:0}]],
    dair: [[1,{armReach:0.8,armUp:0.3,lean:0.15,legFwdLift:4,legFwdX:6}],[7,{armReach:0,armUp:1,lean:-0.05,legBackLift:4,legFwdLift:6}],[13,{armReach:0,armUp:1,crouch:0.3,lean:0,legFwdLift:8}],[14,{armReach:0.1,armUp:-1,crouch:0.5,lean:0.1,legBackLift:-6,legFwdLift:-6,scaleY:1.05}],[16,{armReach:0.1,armUp:-1,crouch:0.5,lean:0.12,legBackLift:-6,legFwdLift:-6}],[19,{armReach:0.1,armUp:-1,crouch:0.4,lean:0.12,legBackLift:-4,legFwdLift:-4}],[49,{armReach:0.1,armUp:-0.8,crouch:0.4,lean:0.1,legBackLift:-4,legFwdLift:-4}],[79,{armReach:0.8,armUp:0.2,lean:0.15,legFwdX:6}]],
    dash: [[1,{armReach:0.6,armUp:-0.2,crouch:0.5,lean:0.2,legBackX:-8,legFwdX:8}],[18,{armReach:0,armUp:1,lean:-0.2,legBackX:-8,legFwdX:10,scaleY:1.05}],[20,{armReach:0.2,armUp:1,lean:-0.15,legBackLift:4,legBackX:-8,legFwdLift:6,legFwdX:10,scaleY:1.05}],[23,{armReach:0.5,armUp:0.5,lean:0.1,legBackX:-10,legFwdLift:4,legFwdX:10}],[37,{armReach:1,armUp:-0.5,crouch:0.7,lean:0.3,legBackX:-12,legFwdX:12}],[56,{armReach:0.6,armUp:0.2,lean:0.05,legFwdX:6}]],
    dsmash: [[1,{armReach:1,armUp:0.3,crouch:0.2,lean:0.05,legBackX:-8,legFwdX:8}],[6,{armReach:-0.2,armUp:0.8,crouch:0.5,lean:0.15,legBackX:-10,legFwdX:10}],[11,{armReach:-0.3,armUp:0.3,crouch:0.7,lean:0.3,legBackX:-12,legFwdX:12}],[12,{armReach:1,armUp:-0.8,crouch:0.8,lean:0.35,legBackX:-14,legFwdX:14}],[13,{armReach:1,armUp:-0.8,crouch:0.8,lean:0.35,legBackX:-14,legFwdX:14}],[24,{armBackReach:1,armUp:-0.5,crouch:0.8,lean:-0.1,legBackX:-14,legFwdX:10}],[34,{armReach:-0.3,armUp:0.5,crouch:0.6,lean:0.1,legBackX:-8,legFwdX:8}],[56,{armReach:0.3,armUp:0.6,lean:0,legFwdX:6}]],
    dthrow: [[24,{armReach:0.8,armUp:-0.5,crouch:0.6,lean:0.2}],[36,{armReach:0.6,armUp:-0.2,crouch:0.4,lean:0.15}],[48,{armReach:0.5,armUp:0.2,lean:0}]],
    dtilt: [[1,{armReach:0.8,armUp:0.2,crouch:0.5,lean:0.15,legFwdX:8}],[5,{armReach:-0.3,armUp:1,crouch:0.6,lean:0.2,legBackX:-10,legFwdX:10}],[9,{armReach:-0.2,armUp:0.8,crouch:0.7,lean:0.25,legBackX:-12,legFwdX:12}],[10,{armReach:1,armUp:-0.8,crouch:0.8,lean:0.3,legBackX:-14,legFwdX:14}],[11,{armReach:1,armUp:-0.8,crouch:0.8,lean:0.3,legBackX:-14,legFwdX:14}],[20,{armReach:0.9,armUp:-0.5,crouch:0.7,lean:0.25,legBackX:-10,legFwdX:12}],[30,{armReach:0.8,armUp:-0.3,crouch:0.6,lean:0.2,legBackX:-8,legFwdX:10}]],
    fair: [[1,{armReach:0.6,armUp:0.2,crouch:0.2,lean:0.05,legFwdLift:4,legFwdX:4}],[8,{armReach:-0.3,armUp:1,crouch:0.3,lean:-0.1,legFwdLift:6}],[15,{armReach:1,armUp:0.3,lean:0.15,legFwdX:6}],[16,{armReach:1,armUp:0.2,lean:0.15,legFwdX:6}],[20,{armReach:0.8,armUp:-0.2,lean:-0.05,legFwdX:4}],[25,{armReach:1,armUp:0.2,lean:0.2,legFwdX:8}],[38,{armReach:0.6,armUp:0.3,lean:0.05,legFwdX:6}],[51,{armReach:0.3,armUp:0.5,lean:0,legFwdX:4}]],
    fsmash: [[1,{armReach:0.3,armUp:0.8,lean:0,legBackX:-6,legFwdX:6}],[8,{armReach:-0.3,armUp:1,crouch:0.2,lean:-0.15,legBackX:-6,legFwdX:8}],[16,{armReach:-0.2,armUp:0.8,crouch:0.2,lean:-0.1,legBackX:-4,legFwdX:6}],[17,{armReach:1.1,armUp:-0.5,crouch:0.3,lean:0.35,legBackX:-12,legFwdX:12}],[18,{armReach:1.1,armUp:-0.5,crouch:0.3,lean:0.35,legBackX:-12,legFwdX:12}],[34,{armReach:0.9,armUp:-0.3,crouch:0.3,lean:0.3,legBackX:-10,legFwdX:10}],[50,{armReach:0.6,armUp:0.2,lean:0.05,legFwdX:6}]],
    fthrow: [[13,{armReach:1,armUp:0,lean:0.2,legFwdX:10}],[25,{armReach:0.6,armUp:0.1,lean:0.1}],[37,{armReach:0.3,armUp:0.2,lean:0}]],
    ftilt: [[1,{armReach:0.5,armUp:0.5,crouch:0.2,lean:0.05,legFwdX:6}],[7,{armReach:0.8,armUp:-0.3,crouch:0.3,lean:0.2,legFwdX:8}],[14,{armReach:1,armUp:-0.2,crouch:0.3,lean:0.25,legBackX:-8,legFwdX:10}],[15,{armReach:1,armUp:0.2,crouch:0.2,lean:0.25,legBackX:-8,legFwdX:10}],[17,{armReach:1,armUp:-0.3,crouch:0.4,lean:0.3,legBackX:-12,legFwdX:14}],[19,{armReach:1,armUp:-0.3,crouch:0.4,lean:0.3,legBackX:-12,legFwdX:14}],[29,{armReach:0.8,armUp:-0.3,crouch:0.4,lean:0.25,legBackX:-8,legFwdX:10}],[39,{armReach:0.6,armUp:0,crouch:0.4,lean:0.15,legFwdX:6}]],
    getupAttack: [[1,{armReach:0.3,crouch:0.7,lean:0.2}],[8,{armReach:0.5,crouch:0.5,lean:0.15}],[16,{armReach:0.8,crouch:0.3,lean:0.15}],[17,{armReach:1,armUp:0.1,lean:0.2,legFwdX:8}],[21,{armReach:1,armUp:0,lean:0.2,legFwdX:10}],[31,{armReach:0.6,lean:0.1}],[45,{armReach:0.3,lean:0}]],
    jab: [[1,{armReach:0.5,armUp:0.8,lean:0,legFwdX:6}],[3,{armReach:0.2,armUp:1,lean:-0.05,legFwdX:6}],[6,{armReach:-0.2,armUp:1,crouch:0.2,lean:0.1,legBackX:-6,legFwdX:8}],[7,{armReach:1,armUp:-0.2,crouch:0.2,lean:0.3,legBackX:-10,legFwdX:12}],[8,{armReach:1,armUp:-0.2,crouch:0.2,lean:0.3,legBackX:-10,legFwdX:12}],[15,{armReach:0.8,armUp:-0.2,crouch:0.3,lean:0.25,legBackX:-8,legFwdX:10}],[23,{armReach:0.6,armUp:0.2,lean:0.05,legFwdX:6}]],
    nair: [[1,{armReach:-0.2,lean:0.15,legFwdLift:6,legFwdX:14}],[3,{armBackReach:0.4,lean:0.2,legFwdLift:10,legFwdX:10}],[6,{armReach:-0.3,lean:0.15,legFwdLift:8,legFwdX:16}],[7,{armReach:-0.2,lean:0.15,legFwdLift:6,legFwdX:18}],[19,{armReach:-0.2,lean:0.12,legFwdLift:6,legFwdX:16}],[31,{armReach:-0.2,lean:0.1,legFwdLift:4,legFwdX:16}],[34,{lean:0.05,legFwdLift:2,legFwdX:12}],[38,{armReach:0.2,lean:0,legFwdX:8}]],
    // L-11 (2026-11-17・manifest 136): リンク横B (ブーメラン投げ) の近似キーフレーム。
    // ソース GIF が無いため報告書の記述 (体の後ろからの振りかぶり・ややアンダースロー) からの手作り。
    // 発生 27F / 総 45F に合わせる。正確なトレースではないため要再確認。
    sideB: [[1,{armReach:0.2,lean:0.05}],[14,{armBackReach:0.6,lean:-0.1,legFwdX:6}],[27,{armReach:1,armUp:-0.2,lean:0.2,legFwdX:8}],[35,{armReach:0.5,lean:0.1}],[45,{armReach:0.1,lean:0.02}]],
    uair: [[1,{armReach:1,armUp:0,crouch:0.3,lean:0.15,legFwdLift:4}],[5,{armReach:1,armUp:0,crouch:0.3,lean:0.1}],[10,{armReach:0.2,armUp:1,lean:-0.05,legBackLift:4,legFwdLift:6}],[11,{armBackUp:0.3,armReach:0.1,armUp:1,lean:-0.35,legBackX:-10,legFwdX:12,scaleY:1.05}],[35,{armReach:0.1,armUp:1,lean:-0.3,legBackX:-8,legFwdX:10}],[59,{armReach:0.8,armUp:0.2,lean:0.05,legFwdX:6}]],
    upB: [[1,{armReach:0.3,armUp:0.8,lean:0,legBackX:-8,legFwdX:8}],[3,{armReach:-0.2,armUp:1,crouch:0.3,lean:-0.1,legBackX:-6,legFwdX:8}],[6,{armReach:1,armUp:0,crouch:0.3,lean:0.25,legBackX:-10,legFwdX:12}],[7,{armReach:1,armUp:0,crouch:0.3,lean:0.3,legBackX:-12,legFwdX:14}],[8,{armReach:1,armUp:0,crouch:0.3,lean:0.3,legBackX:-12,legFwdX:14}],[42,{armReach:0.8,armUp:0.2,lean:0.1,legFwdX:6}],[76,{armReach:0.8,armUp:-0.2,crouch:0.4,lean:0.2,legBackX:-8,legFwdX:10}]],
    upBAir: [[1,{armReach:1,armUp:0.3,lean:0.05,legBackLift:4,legFwdLift:4,legFwdX:6}],[4,{armReach:0.8,armUp:0.5,lean:0.1,legFwdLift:6,legFwdX:6}],[7,{armReach:1,armUp:0,lean:0.15,legBackLift:4,legFwdLift:6,legFwdX:8}],[8,{armReach:1,armUp:0,lean:0.15,legBackLift:4,legFwdLift:8,legFwdX:8}],[28,{armReach:0.8,armUp:0.2,lean:0,legBackLift:6,legFwdLift:6,legFwdX:6}],[49,{armReach:0.8,armUp:0.5,lean:-0.1,legBackLift:4,legFwdLift:6,legFwdX:6}],[70,{armReach:1,armUp:0.2,lean:0.05,legFwdLift:4,legFwdX:6}],[92,{armReach:0.3,armUp:0.8,lean:-0.05,legFwdLift:4,legFwdX:4}]],
    usmash: [[1,{armReach:0.3,armUp:-0.5,crouch:0.7,lean:0.2,legBackX:-6,legFwdX:6}],[5,{armReach:0.3,armUp:-0.5,crouch:0.7,lean:0.2}],[9,{armReach:0.5,armUp:-0.3,crouch:0.6,lean:0.15,legBackX:-6,legFwdX:8}],[10,{armReach:0.5,armUp:0.5,crouch:0.5,lean:0.1,legBackX:-6,legFwdX:8}],[27,{armBackUp:0.3,armReach:0.2,armUp:1,lean:0,legBackX:-8,legFwdX:10}],[45,{armReach:0.3,armUp:1,lean:-0.1,legBackX:-4,legFwdLift:6,legFwdX:6}],[61,{armReach:0.5,armUp:-0.3,crouch:0.6,lean:0.2,legBackX:-6,legFwdX:6}],[77,{armReach:0.6,armUp:0,lean:0.05,legFwdX:4}]],
    uthrow: [[28,{armReach:0.2,armUp:1,lean:-0.1,legFwdLift:8}],[39,{armReach:0.3,armUp:0.5,lean:0}],[49,{armReach:0.3,armUp:0.2,lean:0}]],
    utilt: [[1,{armReach:0.6,armUp:-0.3,crouch:0.4,lean:0.15,legFwdX:6}],[4,{armReach:0.8,armUp:-0.2,crouch:0.3,lean:0.2,legFwdX:8}],[7,{armReach:1,armUp:0,crouch:0.2,lean:0.2,legFwdX:8}],[8,{armReach:0.5,armUp:0.8,crouch:0.2,lean:0.3,legBackX:-6,legFwdX:8}],[10,{armReach:0.2,armUp:1,lean:0.3,legBackX:-8,legFwdX:10}],[12,{armReach:0.5,armUp:0.8,lean:0.25,legBackX:-6,legFwdX:8}],[23,{armReach:0.8,armUp:0,crouch:0.3,lean:0.2,legFwdX:6}],[35,{armReach:0.6,armUp:-0.2,crouch:0.4,lean:0.15,legFwdX:6}]],
  },
  mario: {
    bair: [[1,{armReach:-0.2,lean:0.05,legFwdLift:4}],[3,{armBackReach:0.3,lean:-0.05,legBackLift:6,legBackX:-8}],[5,{armBackReach:0.5,lean:-0.1,legBackLift:8,legBackX:-14,tumble:0.8}],[6,{armBackReach:0.6,lean:-0.12,legBackLift:8,legBackX:-18,tumble:1.5}],[7,{armBackReach:0.6,lean:-0.12,legBackLift:8,legBackX:-18,tumble:1.5}],[9,{armBackReach:0.6,lean:-0.12,legBackLift:8,legBackX:-18,tumble:1.5}],[20,{armBackReach:0.3,lean:-0.08,legBackLift:6,legBackX:-12,tumble:1}],[33,{armReach:-0.2,lean:0,legBackLift:4,legBackX:-6,tumble:0.3}]],
    bthrow: [[44,{armBackReach:0.8,armUp:0,lean:0.14,legFwdX:6}],[59,{armBackReach:0.5,lean:0.1}]],
    dair: [[1,{armReach:-0.2,lean:0.05,legFwdLift:4}],[2,{armBackReach:0.6,armReach:0.6,armUp:0.3,lean:0,legFwdLift:4}],[4,{armBackReach:0.9,armReach:0.9,armUp:0.1,lean:0,legFwdLift:4}],[5,{armBackReach:1,armReach:1,armUp:0,lean:0,legBackLift:6,legFwdLift:6,scaleX:1.05,tumble:0.8}],[14,{armBackReach:0.6,armReach:0.6,crouch:0.2,lean:0.1,legBackLift:8,legFwdLift:8,scaleY:0.97,tumble:2.2}],[23,{armBackReach:1,armReach:1,armUp:0.4,lean:0,legBackLift:6,legBackX:-14,legFwdLift:6,legFwdX:16,scaleX:1.1,tumble:3.14}],[30,{armBackReach:1,armReach:1,armUp:0.4,lean:0,legBackLift:4,legBackX:-12,legFwdLift:4,legFwdX:14,scaleX:1.08,tumble:3.14}],[37,{armBackReach:0.8,armReach:0.8,armUp:0.3,lean:0,legBackLift:4,legBackX:-10,legFwdLift:4,legFwdX:12,tumble:1.6}]],
    dash: [[1,{armBackReach:0.4,armReach:-0.3,crouch:0.5,lean:0.2,legFwdLift:4,legFwdX:8}],[3,{armReach:-0.2,crouch:0.55,lean:0.22,legFwdLift:4,legFwdX:10}],[5,{armReach:0.5,armUp:-0.4,crouch:0.55,lean:0.24,legFwdLift:2,legFwdX:12}],[6,{armReach:0.3,armUp:0,crouch:0.5,lean:0.24,legBackX:-8,legFwdLift:2,legFwdX:16}],[7,{armReach:0.3,armUp:0,crouch:0.5,lean:0.24,legBackX:-8,legFwdLift:2,legFwdX:16}],[9,{armReach:0.2,armUp:0,crouch:0.5,lean:0.22,legFwdLift:2,legFwdX:14}],[23,{armReach:-0.2,armUp:0.5,crouch:0.5,lean:0.18,legFwdX:6}],[37,{armReach:0,crouch:0.5,lean:0.12}]],
    dsmash: [[1,{armBackReach:0.5,armReach:0.5,armUp:-0.3,crouch:0.7,lean:0.08}],[2,{armBackReach:0.3,armReach:0.6,armUp:-0.4,crouch:0.75,lean:0.08}],[4,{armReach:0.5,armUp:-0.5,crouch:0.7,lean:0.1,legFwdX:8,scaleY:0.94}],[5,{armReach:0.5,armUp:-0.5,crouch:0.7,lean:0.1,legFwdLift:4,legFwdX:14,scaleY:0.94}],[9,{armBackReach:0.3,armReach:0.3,armUp:-0.5,crouch:0.8,lean:0,legBackX:-6,legFwdX:6,scaleY:0.94}],[14,{armBackReach:0.5,armUp:-0.5,crouch:0.7,lean:-0.1,legBackLift:4,legBackX:-14,scaleY:0.94}],[28,{armReach:0.3,armUp:-0.4,crouch:0.6,lean:0.08,legFwdX:4,scaleY:0.96}],[43,{armReach:0.2,crouch:0.3,lean:0.05}]],
    dthrow: [[18,{armReach:0.8,armUp:-0.8,crouch:0.6,lean:0.24}],[39,{armReach:0.3,crouch:0.55,lean:0.16}]],
    dtilt: [[1,{armReach:0,armUp:-0.3,crouch:0.4,lean:0.12}],[2,{armReach:-0.2,armUp:-0.4,crouch:0.55,lean:0.14}],[4,{armUp:-0.5,crouch:0.6,lean:0.16,legFwdLift:2,legFwdX:8}],[5,{armReach:-0.3,armUp:-0.6,crouch:0.65,lean:0.2,legBackX:-8,legFwdLift:2,legFwdX:18}],[6,{armReach:-0.3,armUp:-0.6,crouch:0.65,lean:0.22,legBackX:-10,legFwdLift:2,legFwdX:20}],[7,{armReach:-0.3,armUp:-0.6,crouch:0.65,lean:0.22,legBackX:-10,legFwdLift:2,legFwdX:20}],[17,{armUp:-0.4,crouch:0.5,lean:0.14,legFwdLift:2,legFwdX:8}],[27,{armReach:0.1,crouch:0.1,lean:0.05}]],
    fair: [[1,{armReach:-0.2,lean:0.05,legFwdLift:6,legFwdX:4}],[8,{armBackReach:-0.3,armReach:-0.4,armUp:0.6,lean:-0.08,legBackLift:4,legFwdLift:8}],[16,{armReach:0.2,armUp:1,lean:-0.05,scaleY:1.04}],[17,{armReach:1,armUp:-0.6,lean:0.2,legFwdX:8}],[18,{armReach:1,armUp:-0.7,lean:0.24,legBackLift:4,legFwdX:10}],[20,{armReach:1,armUp:-0.8,lean:0.3,legBackX:-6,legFwdX:12,scaleY:0.98}],[39,{armBackReach:0.4,armReach:-0.3,lean:-0.1,legBackLift:8,legFwdX:6}],[59,{armReach:-0.2,lean:0.05,legFwdLift:4}]],
    fsmash: [[1,{armReach:-0.3,crouch:0.1,lean:0.05}],[7,{armReach:-0.7,armUp:-0.2,crouch:0.25,lean:-0.18,legBackX:-6}],[14,{armReach:0.4,crouch:0.1,lean:0.1,legFwdX:8}],[15,{armReach:1.1,armUp:0,lean:0.22,legFwdLift:2,legFwdX:10}],[16,{armReach:1.1,armUp:-0.1,lean:0.26,legBackX:-6,legFwdLift:2,legFwdX:12}],[17,{armReach:1.1,armUp:-0.1,lean:0.26,legBackX:-6,legFwdLift:2,legFwdX:12}],[32,{armReach:0.3,lean:0.08,legFwdX:4}],[47,{armReach:0.1,lean:0.05}]],
    fthrow: [[13,{armReach:1,armUp:0.1,lean:0.2,legFwdX:8}],[27,{armReach:0.6,lean:0.12}]],
    ftilt: [[1,{armReach:0.2,crouch:0.3,lean:0.08}],[2,{armBackReach:-0.2,armReach:-0.3,crouch:0.4,lean:0.1}],[4,{armReach:-0.2,crouch:0.3,lean:0.12,legFwdLift:8,legFwdX:6}],[5,{armBackReach:-0.3,armReach:-0.3,crouch:0.2,lean:0.18,legBackX:-8,legFwdLift:4,legFwdX:18}],[6,{armBackReach:-0.4,armReach:-0.4,crouch:0.15,lean:0.24,legBackX:-10,legFwdLift:4,legFwdX:20}],[7,{armBackReach:-0.4,armReach:-0.4,crouch:0.15,lean:0.24,legBackX:-10,legFwdLift:4,legFwdX:20}],[16,{armReach:0,crouch:0.2,lean:0.1,legFwdLift:4,legFwdX:8}],[25,{armReach:0.1,crouch:0.1,lean:0.05}]],
    jab: [[1,{armReach:0.3,crouch:0.1,lean:0.05}],[2,{armReach:1,armUp:0.1,lean:0.1}],[3,{armReach:1,armUp:0.1,lean:0.12}],[11,{armReach:0.4,lean:0.06}],[19,{armReach:0.1,lean:0.05}]],
    nair: [[1,{armReach:-0.2,lean:0.05,legFwdLift:6,legFwdX:4}],[2,{armBackReach:-0.2,lean:0.06,legFwdLift:6,legFwdX:6}],[3,{armBackReach:-0.3,armReach:-0.3,lean:0.12,legBackLift:4,legBackX:-6,legFwdLift:8,legFwdX:16}],[4,{armBackReach:-0.3,armReach:-0.3,lean:0.14,legBackLift:4,legBackX:-8,legFwdLift:8,legFwdX:18}],[5,{armBackReach:-0.3,armReach:-0.3,lean:0.12,legBackLift:4,legBackX:-6,legFwdLift:8,legFwdX:16}],[25,{armBackReach:-0.2,armReach:-0.2,lean:0.08,legBackX:-4,legFwdLift:6,legFwdX:14}],[45,{armReach:-0.2,lean:0.05,legFwdLift:4}]],
    sideB: [[1,{armReach:0.2,lean:0.05}],[6,{armReach:0.5,armUp:0.1,lean:0.1,legFwdX:6}],[11,{armReach:0.8,armUp:0.2,lean:0.14,legFwdX:8}],[12,{armReach:0.8,armUp:0.2,lean:0.14,legFwdX:8}],[13,{armReach:0.8,armUp:0.2,lean:0.14,legFwdX:8}],[14,{armReach:0.8,armUp:0.2,lean:0.14,legFwdX:8}],[24,{armReach:0.3,lean:0.08}],[35,{armReach:0.1,lean:0.05}]],
    uair: [[1,{armReach:-0.2,lean:0.05,legFwdLift:4,legFwdX:4}],[2,{armReach:0.2,armUp:0.6,lean:-0.05,legFwdLift:6}],[3,{armUp:0.5,lean:-0.35,legBackLift:4,legFwdLift:16,legFwdX:6}],[4,{armUp:0.4,lean:-0.7,legBackLift:6,legFwdLift:18,legFwdX:8,scaleY:1.05}],[5,{armUp:0.4,lean:-0.75,legBackLift:6,legFwdLift:18,legFwdX:8,scaleY:1.05}],[7,{armUp:0.3,lean:-0.7,legBackLift:18,legBackX:2,legFwdLift:8,legFwdX:4,scaleY:1.05}],[18,{armReach:-0.3,lean:-0.3,legBackLift:8,legFwdLift:8,scaleY:0.96}],[30,{armReach:-0.2,lean:0,legFwdLift:4}]],
    upB: [[1,{armReach:-0.2,armUp:-0.3,crouch:0.6,lean:0.08}],[2,{armReach:-0.2,armUp:-0.3,crouch:0.6,lean:0.08}],[3,{armReach:0.2,armUp:1,lean:-0.06,legBackLift:8,legFwdLift:8,scaleY:1.08}],[10,{armReach:0.2,armUp:1,lean:-0.1,legBackLift:6,legFwdLift:10,scaleY:1.08}],[18,{armReach:0.3,armUp:1,lean:-0.15,legBackLift:8,legFwdLift:8,scaleY:1.06}],[28,{armReach:-0.2,armUp:0.2,lean:0,legBackLift:6,legFwdLift:6}],[38,{armReach:-0.3,armUp:0.5,lean:-0.05,legBackLift:4,legFwdLift:8,legFwdX:4}]],
    usmash: [[1,{armReach:-0.2,crouch:0.5,lean:0.1}],[4,{armReach:-0.2,armUp:-0.4,crouch:0.6,lean:0.1}],[8,{armReach:0.4,armUp:0.3,crouch:0.3,lean:-0.05,scaleY:1.04}],[9,{armBackReach:0.7,armReach:0.7,armUp:0.5,lean:-0.14,scaleY:1.06}],[10,{armBackReach:0.7,armReach:0.7,armUp:0.5,lean:-0.14,scaleY:1.06}],[12,{armBackReach:0.3,armReach:0.4,armUp:0.3,lean:-0.1,scaleY:1.03}],[25,{armReach:-0.2,crouch:0.4,lean:0.16}],[39,{armReach:0.1,lean:0.05}]],
    uthrow: [[18,{armBackUp:0.5,armReach:0.5,armUp:1,lean:-0.12,scaleY:1.04}],[39,{armBackUp:0.3,armReach:0.4,armUp:0.8,lean:-0.08}]],
    utilt: [[1,{armReach:0.2,crouch:0.4,lean:0.1}],[2,{armReach:0.1,crouch:0.5,lean:0.12}],[4,{armReach:0.2,armUp:0.4,crouch:0.3,lean:0}],[5,{armReach:0.2,armUp:1,lean:-0.06,scaleY:1.03}],[8,{armBackUp:0.3,armReach:0.1,armUp:1,lean:-0.12,scaleY:1.02}],[11,{armReach:0.2,armUp:0.7,lean:-0.08}],[20,{armReach:-0.2,crouch:0.2,lean:0}],[29,{armReach:0.1,lean:0.05}]],
  },
  marth: {
    bair: [[1,{armReach:0.6,armUp:0.2,lean:0.05}],[3,{armBackReach:0.5,armReach:-0.3,armUp:0.9,lean:-0.08}],[6,{armBackReach:0.4,armBackUp:-0.3,lean:-0.1,legBackX:-6}],[7,{armBackReach:0.8,armBackUp:-0.4,lean:-0.12}],[9,{armBackReach:0.9,armBackUp:0.8,lean:-0.15}],[11,{armBackReach:0.8,armBackUp:1,lean:-0.12}],[25,{armReach:0.5,armUp:0.2,lean:0}],[39,{armReach:0.4,armUp:0,lean:0.05}]],
    bthrow: [[1,{armReach:0.6,armUp:0.1,crouch:0.3,lean:0.1}],[15,{armBackReach:0.8,armBackUp:0.2,lean:-0.1}],[31,{armReach:0.3,armUp:0,lean:0}],[47,{armReach:0.3,armUp:0,lean:0}]],
    dair: [[1,{armReach:0.2,armUp:1,lean:-0.15}],[5,{armReach:0.6,armUp:0.5,lean:0.15}],[9,{armReach:0.9,armUp:-0.3,lean:0.2}],[10,{armReach:0.8,armUp:-0.7,lean:0.15}],[11,{armReach:0.2,armUp:-1,lean:0.1}],[12,{armReach:0.6,armUp:-0.8,lean:0.15}],[13,{armReach:0.8,armUp:-0.5,lean:0.15}],[35,{armReach:0.3,armUp:0.8,lean:0}],[59,{armReach:0.4,armUp:0,lean:0.05}]],
    dash: [[1,{armReach:0.8,armUp:0,crouch:0.4,lean:0.3}],[6,{armReach:-0.2,armUp:0.3,crouch:0.4,lean:0.25}],[12,{armReach:0.2,armUp:-0.2,crouch:0.4,lean:0.3}],[13,{armReach:1,armUp:-0.2,crouch:0.4,lean:0.3,legFwdX:12}],[14,{armReach:1,armUp:0,crouch:0.4,lean:0.3,legFwdX:12}],[16,{armReach:0.8,armUp:0.6,lean:0.2}],[32,{armReach:0.3,armUp:0.5,lean:0.15}],[49,{armReach:0.3,armUp:0,lean:0.05}]],
    downB: [[1,{armReach:0.7,armUp:0.1,lean:0.1}],[21,{armReach:0.7,armUp:0.1,crouch:0.4,lean:0.15}],[42,{armReach:0.6,armUp:0.1,crouch:0.3,lean:0.1}],[64,{armReach:0.3,armUp:0,lean:0.05}]],
    dsmash: [[1,{armReach:0.2,armUp:0,crouch:0.2,lean:0}],[3,{armReach:0.2,armUp:0.8,crouch:0.4,lean:-0.05}],[5,{armReach:0.3,armUp:-0.3,crouch:0.7,lean:0.05}],[6,{armReach:1,armUp:-0.3,crouch:0.7,lean:0.2,legFwdX:8}],[14,{armBackReach:0.6,armBackUp:0,crouch:0.7,lean:-0.1}],[23,{armBackReach:1,armBackUp:0.2,armUp:-0.4,crouch:0.7,lean:-0.12}],[39,{armReach:0.4,armUp:0.2,crouch:0.5,lean:0.1}],[56,{armReach:0.3,armUp:0,crouch:0.3,lean:0.05}]],
    dthrow: [[1,{armReach:0.6,armUp:0.1,crouch:0.3,lean:0.1}],[14,{armReach:0.9,armUp:0,crouch:0.4,lean:0.25}],[28,{armReach:0.5,armUp:0.3,crouch:0.3,lean:0.15}],[42,{armReach:0.3,armUp:0,lean:0.05}]],
    dtilt: [[1,{armReach:0.6,armUp:0,crouch:0.5,lean:0.2}],[3,{armReach:-0.4,armUp:-0.2,crouch:0.6,lean:0.25}],[6,{armReach:0.3,armUp:-0.2,crouch:0.7,lean:0.25}],[7,{armReach:1,armUp:-0.2,crouch:0.7,lean:0.25,legFwdX:10}],[8,{armReach:1,armUp:-0.2,crouch:0.7,lean:0.25,legFwdX:10}],[15,{armReach:0.4,armUp:0,crouch:0.5,lean:0.2}],[23,{armReach:0.3,armUp:0,crouch:0.4,lean:0.15}]],
    fair: [[1,{armReach:0.5,armUp:0.2,lean:0.05}],[3,{armReach:-0.3,armUp:0.5,lean:-0.05}],[5,{armReach:-0.4,armUp:1,lean:0.1}],[6,{armReach:1,armUp:0.5,lean:0.2,legFwdX:6}],[7,{armReach:1,armUp:0.1,lean:0.2}],[8,{armReach:1,armUp:-0.4,lean:0.25}],[21,{armReach:0.4,armUp:-0.3,crouch:0.3,lean:0.25}],[37,{armReach:0.4,armUp:0,lean:0.05}]],
    fsmash: [[1,{armReach:0.2,armUp:0.1,lean:0}],[5,{armReach:-0.3,armUp:0.3,crouch:0.3,lean:0.05}],[9,{armBackReach:0.3,armReach:-0.6,armUp:1,crouch:0.2,lean:-0.14}],[10,{armReach:0.3,armUp:1,lean:-0.1}],[11,{armReach:1,armUp:0.3,lean:0.25,legFwdX:12}],[13,{armReach:1,armUp:-0.4,lean:0.3,legFwdX:14}],[32,{armReach:0.2,armUp:0.4,crouch:0.4,lean:0.2}],[51,{armReach:0.3,armUp:0,lean:0}]],
    fthrow: [[1,{armReach:0.6,armUp:0.1,crouch:0.3,lean:0.1}],[10,{armReach:0.8,armUp:0,crouch:0.3,lean:0.2}],[20,{armReach:0.8,armUp:0,lean:0.3}],[31,{armReach:0.7,armUp:0,lean:0.25}]],
    ftilt: [[1,{armReach:0.4,armUp:0.1,lean:0.05}],[4,{armReach:-0.5,armUp:-0.2,crouch:0.3,lean:0.15}],[7,{armReach:0.2,armUp:-0.3,crouch:0.3,lean:0.2}],[8,{armReach:1,armUp:-0.2,crouch:0.3,lean:0.2,legFwdX:8}],[9,{armReach:1,armUp:0,crouch:0.3,lean:0.25,legFwdX:12}],[11,{armReach:0.5,armUp:1,crouch:0.3,lean:0.1}],[22,{armReach:0.2,armUp:0.6,lean:0.15}],[33,{armReach:0.3,armUp:0,lean:0.05}]],
    jab: [[1,{armReach:0.3,armUp:0,lean:0.05}],[2,{armReach:-0.3,armUp:0.8,lean:-0.05}],[4,{armReach:0.3,armUp:-0.2,lean:0.1}],[5,{armReach:1,armUp:0,lean:0.15}],[6,{armReach:1,armUp:0,lean:0.15}],[15,{armReach:0.4,armUp:-0.2,lean:0.15}],[25,{armReach:0.3,armUp:0,lean:0.05}]],
    nair: [[1,{armReach:0.6,armUp:0.1,lean:0.08,legFwdLift:6,legFwdX:8}],[6,{armReach:1,armUp:0,lean:0.15,legFwdX:4}],[14,{armBackReach:0.8,armBackUp:0.2,lean:-0.1,legBackX:-8}],[15,{armBackReach:1,armBackUp:0.3,lean:-0.12}],[18,{armBackReach:0.9,armBackUp:0.9,lean:-0.15}],[21,{armReach:1,armUp:-0.3,lean:0.1}],[35,{armReach:0.5,armUp:-0.5,crouch:0.4,lean:0.2}],[49,{armReach:0.4,armUp:0,lean:0.05}]],
    neutralB: [[1,{armReach:0.9,armUp:0.1,lean:0.05}],[4,{armReach:-0.5,armUp:0,crouch:0.2,lean:-0.1}],[7,{armReach:-0.3,armUp:-0.2,crouch:0.3,lean:-0.1}],[8,{armReach:1,armUp:0,lean:0.3,legBackX:-10,legFwdX:16}],[20,{armReach:0.8,armUp:0,crouch:0.2,lean:0.2}],[32,{armReach:0.5,armUp:0,lean:0.05}]],
    sideB: [[1,{armReach:0.3,lean:0.05}],[5,{armBackReach:0.4,lean:-0.1}],[9,{armReach:1,armUp:0.1,lean:0.25,legFwdX:8}],[12,{armReach:1,armUp:0.1,lean:0.25,legFwdX:8}],[20,{armReach:0.6,lean:0.1}],[39,{armReach:0.3}]],
    uair: [[1,{armReach:0.4,armUp:0.2,lean:0.1}],[3,{armReach:0.2,armUp:0,crouch:0.2,lean:0.15}],[4,{armReach:0.5,armUp:0.3,lean:0.1}],[5,{armReach:0.7,armUp:0.7,lean:0.15}],[7,{armReach:0.2,armUp:1,lean:-0.15,scaleY:1.05}],[9,{armBackReach:0.5,armBackUp:0.9,lean:-0.2}],[20,{armUp:0.3,lean:0,tumble:3.14}],[45,{armReach:0.4,armUp:0,lean:0.05}]],
    upB: [[1,{armReach:0.3,armUp:0.8,crouch:0.4,lean:0.1}],[3,{armReach:0.3,armUp:-0.2,crouch:0.6,lean:0.15}],[5,{armReach:0.6,armUp:0.9,bobY:-6,lean:0.1}],[6,{armReach:0.4,armUp:1,bobY:-10,lean:-0.05,scaleY:1.1}],[22,{armReach:0.3,armUp:0.8,lean:0}],[39,{armReach:0.3,armUp:0.5,lean:0.05}]],
    usmash: [[1,{armReach:0.3,armUp:0.1,lean:0}],[6,{armReach:0.3,armUp:-0.3,crouch:0.4,lean:0.05}],[12,{armReach:0.2,armUp:0.8,crouch:0.3,lean:-0.05}],[13,{armReach:0.2,armUp:1,lean:-0.1,legFwdX:4}],[15,{armReach:0.1,armUp:1,lean:-0.12}],[17,{armReach:0.1,armUp:1,lean:-0.12}],[37,{armReach:0.2,armUp:0.7,crouch:0.3,lean:0.1}],[58,{armReach:0.3,armUp:0,lean:0}]],
    uthrow: [[1,{armReach:0.6,armUp:0.1,crouch:0.3,lean:0.1}],[14,{armReach:0.3,armUp:1,lean:-0.15}],[29,{armReach:0.2,armUp:0.9,lean:-0.1}],[44,{armReach:0.3,armUp:0,lean:0}]],
    utilt: [[1,{armReach:0.3,armUp:0,lean:0.05}],[3,{armReach:-0.3,armUp:-0.2,crouch:0.2,lean:0.1}],[5,{armReach:-0.2,armUp:-0.4,crouch:0.3,lean:0.1}],[6,{armReach:0.8,armUp:0.8,crouch:0.2,lean:0.1}],[9,{armReach:0.1,armUp:1,lean:-0.1}],[12,{armBackReach:0.8,armBackUp:0.5,lean:0.15}],[22,{armReach:0.3,armUp:0.2,crouch:0.2,lean:0.1}],[33,{armReach:0.3,armUp:0,lean:0.05}]],
  },
  pikachu: {
    bair: [[1,{armReach:0.4,lean:0.1,legBackLift:4,legFwdLift:4,scaleY:0.95}],[2,{armBackReach:0.5,armReach:0.5,lean:0.15,scaleY:0.95,tumble:0.8}],[4,{armBackReach:0.6,armReach:0.6,lean:0.1,legBackLift:4,legFwdLift:4,scaleY:0.9,tumble:1.3}],[5,{armBackReach:0.6,armReach:0.6,lean:0.1,legBackLift:4,legFwdLift:4,scaleY:0.9,tumble:1.3}],[15,{armBackReach:0.6,armReach:0.6,lean:0.05,legBackLift:6,legFwdLift:6,tumble:0.5}],[25,{armBackReach:0.6,armReach:0.6,lean:0,legBackLift:8,legFwdLift:8,scaleX:1.1}],[34,{armBackReach:0.5,armReach:0.5,lean:0,legFwdLift:6}],[43,{armReach:0.3,lean:0.05,legFwdLift:4,scaleY:0.98}]],
    bthrow: [[26,{armBackReach:1,armUp:0,lean:-0.15,legBackX:-8}],[38,{armBackReach:0.6,armUp:0.1,lean:-0.05}],[49,{armReach:0.3,armUp:0.2,lean:0}]],
    dair: [[1,{armReach:0.4,crouch:0.3,lean:0.05,scaleY:0.95}],[13,{armUp:-0.5,crouch:0.5,lean:0.1,legFwdLift:-4,scaleY:0.9}],[14,{armUp:-0.7,crouch:0.5,lean:0.1,legFwdLift:-8,scaleY:0.95,tumble:3.14}],[16,{armUp:-0.7,crouch:0.5,lean:0.1,legFwdLift:-8,scaleY:0.95,tumble:3.14}],[31,{armUp:-0.7,crouch:0.5,lean:0.1,legFwdLift:-6,scaleY:0.95,tumble:3.14}],[47,{armReach:0.5,armUp:0.2,crouch:0.3,lean:0.2,scaleY:0.95}]],
    dash: [[1,{armReach:0.4,crouch:0.3,lean:0.4,legFwdX:10,scaleY:0.95}],[3,{armReach:0.5,crouch:0.3,lean:0.45,legFwdX:12}],[5,{armReach:0.6,crouch:0.3,lean:0.5,legFwdX:14}],[6,{armReach:0.8,lean:0.5,legFwdLift:2,legFwdX:16,scaleY:0.9}],[8,{armReach:0.8,lean:0.5,legFwdLift:2,legFwdX:16,scaleY:0.9}],[21,{armReach:0.5,crouch:0.3,lean:0.3,legFwdX:10}],[35,{armReach:0.3,crouch:0.2,lean:0.1,legFwdX:4}]],
    downB: [[1,{armReach:0.3,armUp:1,crouch:0.5,lean:-0.06,legFwdLift:6,scaleY:0.9}],[13,{armReach:0.3,armUp:1,crouch:0.5,lean:-0.1,legFwdLift:6,scaleY:0.9}],[27,{armUp:0.8,crouch:0.4,lean:0,scaleY:0.92}],[41,{armReach:0.5,armUp:0.3,crouch:0.3,lean:0.2}]],
    dsmash: [[1,{armBackUp:0.5,crouch:0.3,lean:0.1,legFwdX:4}],[4,{armBackReach:0.5,armBackUp:0.3,crouch:0.5,lean:0.15}],[7,{armBackReach:0.8,crouch:0.7,lean:0.2,scaleY:0.9}],[8,{armBackReach:0.8,armReach:0.8,crouch:0.7,lean:0.2,scaleX:1.1,scaleY:0.9}],[15,{armBackReach:0.8,armReach:0.8,crouch:0.7,lean:0.2,scaleX:1.12,scaleY:0.88}],[23,{armBackUp:1,crouch:0.6,lean:0.25,legFwdLift:6,tumble:2.5}],[44,{armBackUp:0.5,crouch:0.3,lean:0.1}],[65,{armBackUp:0.5,crouch:0.2,lean:0}]],
    dthrow: [[21,{armReach:0.8,armUp:-0.5,crouch:0.6,lean:0.2}],[36,{armReach:0.6,armUp:-0.2,crouch:0.4,lean:0.15}],[51,{armReach:0.5,armUp:0.2,lean:0}]],
    dtilt: [[1,{armBackUp:0.3,crouch:0.6,lean:0.15,legFwdX:6}],[6,{armBackUp:0.5,crouch:0.7,lean:0.2,legFwdX:8}],[7,{armBackUp:0.8,crouch:0.7,lean:0.3,legFwdX:10,scaleY:0.9}],[8,{armBackUp:0.8,crouch:0.7,lean:0.3,legFwdX:10,scaleY:0.9}],[12,{armBackUp:0.5,crouch:0.7,lean:0.25,legFwdX:8}],[18,{armBackUp:0.5,crouch:0.5,lean:0.15,legFwdX:4}]],
    fair: [[1,{armBackReach:0.3,armReach:0.5,lean:0.05,legFwdLift:4}],[5,{armBackReach:0.4,armReach:0.6,lean:0.1,legFwdLift:6}],[10,{armReach:0.4,lean:0.3,legBackLift:4,legFwdLift:4,tumble:1.2}],[11,{armBackReach:0.5,armReach:0.5,lean:0.2,legBackLift:4,legFwdLift:4,scaleY:0.9,tumble:1.4}],[19,{armBackReach:0.5,armReach:0.5,lean:0.2,legBackLift:4,legFwdLift:4,scaleY:0.9,tumble:1.4}],[27,{crouch:0.6,lean:0.3,legBackLift:6,legFwdLift:6,scaleY:0.9,tumble:2}],[34,{crouch:0.5,lean:0.2,legFwdLift:6,scaleY:0.92,tumble:1}],[41,{lean:0.05,legFwdLift:4,scaleY:0.98}]],
    fsmash: [[1,{armReach:0.3,crouch:0.2,lean:-0.25,legFwdX:4}],[7,{armReach:0.4,crouch:0.2,lean:-0.25,legFwdX:4}],[14,{armReach:0.5,crouch:0.2,lean:-0.2,legFwdX:6}],[15,{armReach:0.8,crouch:0.3,lean:0.5,legFwdLift:4,legFwdX:14,scaleY:0.95}],[17,{armReach:0.8,crouch:0.3,lean:0.5,legFwdLift:4,legFwdX:14,scaleY:0.95}],[35,{armReach:0.5,crouch:0.3,lean:0.3,legFwdX:10}],[53,{armReach:0.3,crouch:0.4,lean:0.1,legFwdX:4}]],
    fthrow: [[30,{armReach:1,armUp:0,lean:0.2,legFwdX:10}],[36,{armReach:0.6,armUp:0.1,lean:0.1}],[43,{armReach:0.3,armUp:0.2,lean:0}]],
    ftilt: [[1,{armReach:0.4,crouch:0.2,lean:0.05,legFwdX:4}],[3,{armReach:0.3,crouch:0.4,lean:0.25,legFwdX:8}],[5,{armReach:0.3,crouch:0.4,lean:0.4,legFwdLift:4,legFwdX:10}],[6,{armReach:0.8,crouch:0.3,lean:0.55,legFwdLift:4,legFwdX:16}],[7,{armReach:0.8,crouch:0.3,lean:0.55,legFwdLift:4,legFwdX:16}],[8,{armReach:0.8,crouch:0.3,lean:0.55,legFwdLift:4,legFwdX:16}],[18,{armReach:0.5,crouch:0.3,lean:0.3,legFwdX:10}],[29,{armReach:0.3,crouch:0.3,lean:0.1,legFwdX:4}]],
    getupAttack: [[1,{armReach:0.3,crouch:0.7,lean:0.2}],[15,{armReach:0.5,crouch:0.5,lean:0.15}],[30,{armReach:0.6,lean:0.1}],[45,{armReach:0.3,lean:0}]],
    jab: [[1,{armReach:0.4,crouch:0.4,lean:0.05}],[2,{armReach:0.8,crouch:0.2,lean:0.25,legFwdX:8}],[5,{armReach:0.6,crouch:0.2,lean:0.25,legFwdX:10}],[11,{armReach:0.5,crouch:0.2,lean:0.15,legFwdX:6}],[17,{armReach:0.3,crouch:0.2,lean:0.05}]],
    nair: [[1,{armBackReach:0.4,armReach:0.4,lean:0.05,legBackLift:6,legFwdLift:6,scaleX:1.05,scaleY:0.95}],[2,{armBackReach:0.5,armReach:0.5,lean:0.1,legBackLift:8,legFwdLift:8,scaleX:1.08,scaleY:0.94}],[3,{armBackReach:0.5,armReach:0.5,crouch:0.5,lean:0.2,legBackLift:9,legFwdLift:9,scaleX:1.1,scaleY:0.9}],[12,{armBackReach:0.5,armReach:0.5,crouch:0.6,lean:0.25,legBackLift:9,legFwdLift:9,scaleX:1.1,scaleY:0.9}],[22,{armBackReach:0.5,armReach:0.5,crouch:0.6,lean:0.25,legBackLift:9,legFwdLift:9,scaleX:1.1,scaleY:0.9}],[30,{armBackReach:0.4,armReach:0.4,crouch:0.5,lean:0.2,legBackLift:8,legFwdLift:8,scaleY:0.92}],[38,{armBackReach:0.3,armReach:0.3,lean:0.05,legFwdLift:6,scaleY:0.98}]],
    neutralB: [[1,{armReach:0.5,lean:0.05}],[19,{armReach:0.8,armUp:0.3,lean:0.15,legFwdX:6}],[39,{armReach:0.5,lean:0.05}],[51,{armReach:0.3,lean:0}]],
    sideB: [[1,{armReach:0.8,lean:0.15,legFwdX:6}],[8,{armReach:0.6,crouch:0.2,lean:0.25,legFwdX:8}],[16,{lean:0.3,legBackLift:4,legFwdLift:4,scaleY:0.9,tumble:1.2}],[17,{armReach:0.5,lean:0.2,legBackLift:4,legFwdLift:4,scaleY:0.9,tumble:1.4}],[32,{armReach:0.5,lean:0.2,legBackLift:4,legFwdLift:4,scaleY:0.9,tumble:1.4}],[47,{armReach:0.5,lean:0.2,legBackLift:4,legFwdLift:4,scaleY:0.9,tumble:1.4}],[69,{lean:0.2,legFwdLift:6,scaleY:0.92,tumble:0.8}],[91,{lean:0.05,legFwdLift:4,scaleY:0.98}]],
    uair: [[1,{armBackReach:0.5,armBackUp:-0.5,lean:0.1,legFwdLift:4,scaleY:0.95}],[2,{armBackUp:-0.3,lean:0.1,legFwdLift:4}],[3,{armBackUp:0,lean:0,legFwdLift:4}],[4,{armBackUp:1,armUp:0.3,lean:-0.2,legFwdLift:6,scaleY:1}],[6,{armBackUp:1,armUp:0.5,lean:-0.35,legBackLift:4,legFwdLift:6}],[8,{armBackUp:0.8,armUp:0.3,lean:-0.2,legFwdLift:6}],[17,{armBackUp:0.3,lean:0,legFwdLift:4}],[26,{armBackUp:0.5,lean:0,legFwdLift:4,scaleY:1}]],
    upB: [[1,{crouch:0.6,lean:0.1,legBackLift:4,legFwdLift:4,scaleX:1.05,scaleY:0.9}],[6,{crouch:0.6,lean:0.3,scaleY:0.9,tumble:0.6}],[12,{crouch:0.6,lean:0.3,scaleY:0.9,tumble:0.6}],[15,{crouch:0.6,lean:0.3,scaleY:0.9,tumble:0.6}],[18,{crouch:0.5,lean:0.2,scaleY:0.92,tumble:0.4}]],
    usmash: [[1,{armBackUp:0.6,crouch:0.5,lean:0.1,legFwdX:4}],[5,{armBackUp:0.5,crouch:0.5,lean:0.15}],[9,{armBackUp:-0.3,crouch:0.4,lean:0.3,legFwdX:6}],[10,{armBackReach:0.5,armBackUp:0.5,crouch:0.4,lean:0.25,legFwdX:6}],[12,{armBackUp:0.8,crouch:0.4,lean:0.1,legFwdLift:6}],[13,{armBackUp:1,lean:-0.3,legBackLift:4,legFwdLift:8,scaleY:1.05,tumble:-2.5}],[14,{armBackUp:1,lean:-0.3,legBackLift:4,legFwdLift:8,scaleY:1.05,tumble:-2.5}],[20,{armBackUp:0.5,crouch:0.3,lean:-0.1,legFwdX:4}],[44,{armBackUp:0.5,crouch:0.2,lean:0}]],
    uthrow: [[16,{armReach:0.2,armUp:1,lean:-0.1,legFwdLift:8}],[26,{armReach:0.3,armUp:0.5,lean:0}],[35,{armReach:0.3,armUp:0.2,lean:0}]],
    utilt: [[1,{armBackUp:0.5,crouch:0.4,lean:0.05,legFwdX:4}],[3,{armBackUp:0.3,crouch:0.4,lean:0.1}],[6,{armBackUp:-0.3,crouch:0.4,lean:0.15,legFwdX:6}],[7,{armBackUp:1,crouch:0.4,lean:0.2,legFwdX:6}],[10,{armBackUp:1,crouch:0.5,lean:0.3,legFwdLift:6,tumble:2}],[13,{armBackUp:0.8,crouch:0.5,lean:0.25,legFwdLift:6,tumble:1.2}],[19,{armBackUp:0.5,crouch:0.3,lean:0.1,legFwdX:4}],[26,{armBackUp:0.5,crouch:0.2,lean:0}]],
  },
  samus: {
    bair: [[1,{armBackReach:0.2,lean:-0.05,legFwdLift:6,legFwdX:10}],[4,{armBackReach:0.3,lean:-0.1,legFwdLift:4,legFwdX:12}],[8,{armBackReach:0.2,lean:0.05,legBackLift:6,legBackX:-8}],[9,{armBackReach:0.6,lean:-0.45,legBackLift:2,legBackX:-20,legFwdLift:2,legFwdX:4,tumble:-0.5}],[10,{armBackReach:0.6,lean:-0.4,legBackLift:0,legBackX:-20,tumble:-0.45}],[25,{armBackReach:0.2,lean:-0.05,legFwdLift:6,legFwdX:10}],[41,{lean:0,legFwdX:4}]],
    bthrow: [[1,{armReach:0.6,crouch:0.4,lean:0.1}],[8,{armBackReach:0.3,armReach:0.3,crouch:0.4,lean:-0.1}],[12,{armBackReach:1,armUp:0.1,crouch:0.4,lean:-0.2}],[16,{armBackReach:0.6,crouch:0.4,lean:-0.15}],[32,{armReach:0.3,crouch:0.3,lean:0}],[49,{armReach:0.1,lean:0}]],
    dair: [[1,{armReach:0.2,lean:0.05,legFwdLift:4,legFwdX:4}],[9,{armUp:0.2,lean:0.2,legBackLift:8,legFwdLift:-4,legFwdX:6}],[16,{armUp:0,lean:0.35,legBackLift:10,legFwdLift:-10,legFwdX:4}],[17,{armReach:0.5,armUp:-0.3,lean:0.45,legBackLift:10,legBackX:-6,legFwdLift:-14,legFwdX:4}],[19,{armReach:0.5,armUp:-0.3,lean:0.5,legBackLift:10,legBackX:-6,legFwdLift:-14,legFwdX:4}],[21,{armUp:-0.3,lean:0.4,legBackLift:12,legBackX:-8,legFwdLift:-12,legFwdX:6}],[34,{lean:0.15,legFwdLift:2,legFwdX:6}],[48,{lean:0.05,legFwdX:4}]],
    dash: [[1,{armReach:0.2,crouch:0.5,lean:0.2}],[4,{armReach:0.1,crouch:0.6,lean:0.3,scaleY:0.95}],[7,{armReach:0.2,crouch:0.5,lean:0.4}],[8,{armReach:0.4,crouch:0.5,lean:0.45,scaleY:0.95}],[13,{armReach:0.3,crouch:0.4,lean:0.4,legFwdX:8}],[27,{armReach:0.2,crouch:0.6,lean:0.2}],[41,{crouch:0.3,lean:0.1}]],
    dsmash: [[1,{armReach:0.2,crouch:0.3,lean:0.05}],[8,{armReach:0.3,armUp:-0.3,crouch:0.7,lean:0.05}],[9,{armReach:0.8,armUp:-0.5,crouch:0.7,lean:0.1,legFwdLift:2,legFwdX:14,scaleY:0.94}],[16,{armReach:0.4,armUp:-0.4,crouch:0.7,lean:0.05,legFwdX:10}],[17,{armBackReach:0.8,armUp:-0.5,crouch:0.7,lean:-0.1,legBackLift:4,legBackX:-14,scaleY:0.94}],[31,{crouch:0.4,lean:0.1,legFwdLift:2,legFwdX:12}],[44,{crouch:0.2,lean:0.05,legFwdX:4}]],
    dthrow: [[1,{armReach:0.5,crouch:0.5,lean:0.1}],[8,{armReach:0.5,armUp:0.3,crouch:0.5,lean:0.2}],[12,{armReach:0.6,armUp:-0.3,crouch:0.5,lean:0.35}],[21,{armReach:0.6,armUp:-0.5,crouch:0.6,lean:0.4}],[24,{armReach:0.3,crouch:0.4,lean:0.2}],[37,{armReach:0.1,lean:0.05}]],
    dtilt: [[1,{armReach:0.5,crouch:0.5,lean:0.15,legFwdX:6}],[3,{armReach:-0.2,armUp:0.6,crouch:0.6,lean:0.1,legFwdX:6}],[5,{armReach:-0.3,armUp:1,crouch:0.7,lean:0.05,legFwdX:4}],[6,{armReach:-0.3,armUp:0.8,crouch:0.8,lean:0.3,legBackX:-8,legFwdLift:-4,legFwdX:18}],[8,{armReach:-0.3,armUp:0.8,crouch:0.8,lean:0.3,legBackX:-8,legFwdLift:-4,legFwdX:18}],[26,{armReach:0.3,crouch:0.5,lean:0.15,legFwdX:8}],[44,{crouch:0.2,lean:0.05,legFwdX:4}]],
    fair: [[1,{armReach:0.2,lean:0.05,legFwdLift:4,legFwdX:4}],[3,{armReach:0.6,armUp:0.5,lean:0.1,legFwdLift:6,legFwdX:6}],[5,{armReach:0.4,armUp:0.8,lean:0.1,legFwdLift:8,legFwdX:8}],[6,{armReach:0.3,armUp:0.8,lean:0.12,legBackLift:4,legBackX:-6,legFwdLift:14,legFwdX:10}],[18,{armReach:0.4,armUp:-0.2,lean:0.2,legBackX:-8,legFwdLift:6,legFwdX:16}],[30,{armReach:0.5,armUp:-0.3,lean:0.3,legBackX:-10,legFwdLift:-2,legFwdX:18}],[45,{lean:0.1,legFwdLift:4,legFwdX:6,tumble:1.2}],[59,{lean:0.05,legFwdX:4}]],
    fsmash: [[1,{armReach:-0.8,armUp:-0.1,crouch:0.2,lean:-0.16,legBackX:-6}],[5,{armReach:-0.6,armUp:-0.1,crouch:0.25,lean:-0.18,legBackX:-8}],[9,{armReach:-0.8,armUp:-0.1,crouch:0.2,lean:-0.15,legFwdX:4}],[10,{armReach:1.15,armUp:-0.1,lean:0.22,legFwdX:10}],[16,{armReach:0.8,armUp:-0.1,lean:0.15,legFwdX:12}],[32,{armReach:0.3,armUp:0,crouch:0.2,lean:0.05,legFwdX:6}],[48,{armReach:0.1,lean:0}]],
    fthrow: [[1,{armReach:0.6,crouch:0.4,lean:0.15}],[8,{armReach:0.5,armUp:0.4,crouch:0.3,lean:0}],[13,{armReach:0.3,armUp:0.9,crouch:0.2,lean:-0.1}],[16,{armReach:1,armUp:0.2,crouch:0.2,lean:0.3}],[27,{armReach:0.4,crouch:0.3,lean:0.15}],[41,{armReach:0.1,lean:0.05}]],
    ftilt: [[1,{armReach:0.3,lean:0.1,legFwdX:6}],[7,{armBackReach:-0.4,armUp:0.2,lean:0.25,legFwdLift:4,legFwdX:8}],[8,{armBackReach:-0.5,lean:0.5,legBackX:-8,legFwdLift:2,legFwdX:20}],[10,{armBackReach:-0.5,lean:0.45,legBackX:-8,legFwdLift:2,legFwdX:20}],[22,{lean:0.2,legFwdLift:4,legFwdX:10}],[33,{lean:0.05,legFwdX:4}]],
    jab: [[1,{armReach:0.2,lean:0.05}],[2,{armReach:-0.2,lean:0}],[3,{armReach:1,armUp:0.1,lean:0.1}],[4,{armReach:1,armUp:0.1,lean:0.1}],[10,{armReach:0.4,lean:0.05}],[17,{armReach:0.1,lean:0}]],
    nair: [[1,{armReach:0.2,lean:0.05,legFwdX:4}],[4,{armReach:0.2,armUp:0.3,lean:0.1,legFwdLift:6,legFwdX:8}],[7,{crouch:0.2,lean:0.15,legFwdLift:4,legFwdX:6}],[8,{armBackReach:-0.3,armReach:-0.2,lean:0.45,legBackLift:4,legBackX:-8,legFwdLift:2,legFwdX:20,tumble:0.5}],[11,{armReach:-0.2,lean:0.4,legBackLift:6,legBackX:-10,legFwdLift:4,legFwdX:18,tumble:0.45}],[14,{armReach:-0.2,lean:-0.08,legBackLift:10,legBackX:-14,legFwdLift:4,legFwdX:8,tumble:0.3}],[28,{armReach:0.2,lean:0.1,legFwdLift:6,legFwdX:8}],[45,{lean:0.05,legFwdLift:4,legFwdX:4}]],
    neutralB: [[1,{armReach:0.8,armUp:0.1,lean:0.1}],[13,{armReach:0.8,armUp:0.1,lean:0.1}],[16,{armReach:1,armUp:0,lean:0.15}],[28,{armReach:0.5,lean:0.1}],[60,{armReach:0.1,lean:0}]],
    uair: [[1,{armUp:0.2,crouch:0.3,lean:0.05,legFwdLift:6,legFwdX:4}],[2,{armUp:0.2,lean:-0.1,legBackLift:6,legFwdLift:10,legFwdX:4,tumble:1.2}],[4,{lean:-0.1,legBackLift:4,legFwdLift:16,legFwdX:2,tumble:2.6}],[5,{armReach:0.2,armUp:-0.2,lean:0,legBackLift:2,legFwdLift:20,legFwdX:2,tumble:3.1}],[11,{armReach:0.2,armUp:-0.2,lean:0,legBackLift:2,legFwdLift:20,legFwdX:2,tumble:3.1}],[17,{armUp:-0.2,legBackLift:6,legFwdLift:18,legFwdX:4,tumble:2.8}],[28,{legBackLift:4,legFwdLift:12,legFwdX:6,tumble:1}],[39,{crouch:0.2,lean:0.05,legFwdLift:6,legFwdX:4}]],
    upB: [[1,{armBackReach:0.3,armReach:0.3,armUp:0.2,crouch:0.4,lean:0,scaleX:1.05,scaleY:0.95}],[3,{armBackReach:0.5,armReach:0.5,armUp:0.3,crouch:0.3,lean:0,scaleX:1.06,scaleY:0.94}],[4,{armBackReach:0.6,armReach:0.6,armUp:0.4,lean:0,legBackLift:6,legFwdLift:6,scaleX:1.06,scaleY:0.94}],[13,{armBackReach:0.6,armReach:0.6,armUp:0.4,lean:0,legBackLift:6,legFwdLift:6,scaleX:1.06,scaleY:0.94,tumble:1.5}],[26,{armBackReach:0.6,armReach:0.6,armUp:0.4,lean:0,legBackLift:6,legFwdLift:6,scaleX:1.06,scaleY:0.94,tumble:3}],[39,{armReach:0.2,crouch:0.2,lean:0}]],
    upBAir: [[1,{armBackReach:0.3,armReach:0.3,armUp:0.2,crouch:0.3,lean:0,scaleX:1.05,scaleY:0.95}],[4,{armBackReach:0.5,armReach:0.5,armUp:0.3,crouch:0.3,lean:0,scaleX:1.06,scaleY:0.94}],[5,{armBackReach:0.6,armReach:0.6,armUp:0.4,lean:0,legBackLift:6,legFwdLift:6,scaleX:1.06,scaleY:0.94}],[17,{armBackReach:0.6,armReach:0.6,armUp:0.4,lean:0,legBackLift:6,legFwdLift:6,scaleX:1.06,scaleY:0.94,tumble:1.5}],[28,{armBackReach:0.6,armReach:0.6,armUp:0.4,lean:0,legBackLift:6,legFwdLift:6,scaleX:1.06,scaleY:0.94,tumble:3}],[38,{armReach:0.3,crouch:0.3,lean:0}],[48,{armReach:0.1,lean:0}]],
    usmash: [[1,{armReach:0.2,armUp:0.6,crouch:0.5,lean:0}],[5,{armReach:0.2,armUp:0.8,crouch:0.5,lean:-0.03}],[10,{armReach:0.2,armUp:1,crouch:0.5,lean:-0.05}],[11,{armReach:0.3,armUp:0.9,crouch:0.5,lean:-0.06}],[19,{armReach:0.2,armUp:1,crouch:0.5,lean:-0.05,scaleY:0.96}],[28,{armReach:0.3,armUp:0.9,crouch:0.5,lean:-0.04}],[42,{armReach:0.2,armUp:0.5,crouch:0.5,lean:0}],[56,{armUp:0.3,crouch:0.2,lean:0}]],
    uthrow: [[1,{armReach:0.5,crouch:0.5,lean:0.1}],[8,{armReach:0.4,armUp:0.6,crouch:0.3,lean:-0.05}],[13,{armReach:0.2,armUp:1,crouch:0.2,lean:-0.1}],[16,{armReach:0.2,armUp:1,crouch:0.2,lean:-0.05}],[26,{armReach:0.4,armUp:0.6,crouch:0.3,lean:0}],[39,{armReach:0.2,lean:0.05}]],
    utilt: [[1,{armReach:0.2,lean:0.1,legFwdX:6}],[7,{armReach:0.3,armUp:0.6,lean:-0.1,legFwdLift:8,legFwdX:6}],[14,{armUp:0.4,lean:-0.25,legBackLift:2,legFwdLift:18,legFwdX:4}],[15,{armUp:0.3,lean:-0.35,legBackLift:2,legFwdLift:20,legFwdX:4}],[18,{armUp:0.2,lean:-0.15,legFwdLift:12,legFwdX:10}],[28,{lean:0.1,legFwdLift:4,legFwdX:8}],[39,{lean:0.05,legFwdX:4}]],
  },
  steve: {
    bair: [[1,{armReach:1,armUp:0,lean:0.05}],[7,{armReach:0.1,armUp:1,lean:-0.05}],[13,{armBackReach:0.8,armBackUp:-0.2,lean:0.1}],[14,{armBackReach:1,armBackUp:-0.4,lean:0.14}],[16,{armBackReach:1,armBackUp:-0.4,lean:0.14}]],
    bthrow: [[28,{armReach:0.5,armUp:0.1,lean:0.05}],[34,{armReach:0.4,armUp:0.1,lean:0.05}]],
    dair: [[20,{armReach:0.3,armUp:-0.5,crouch:0.6,lean:0.3,legFwdLift:-4,scaleY:1.03}],[25,{armReach:0.3,armUp:-0.5,crouch:0.6,lean:0.3,legFwdLift:-4,scaleY:1.03}],[59,{armReach:0.3,armUp:-0.5,crouch:0.6,lean:0.3,legFwdLift:-4,scaleY:1.03}]],
    dash: [[1,{armReach:0.3,armUp:0.3,lean:0.15,legBackX:-4,legFwdX:6}],[4,{armReach:0.2,armUp:0.8,lean:0.2,legBackX:-10,legFwdX:12}],[7,{armReach:0.7,armUp:-0.1,lean:0.2,legBackX:-12,legFwdX:14}],[8,{armReach:1,armUp:-0.2,lean:0.2,legBackX:-12,legFwdX:14}],[10,{armReach:1,armUp:-0.2,lean:0.2,legBackX:-12,legFwdX:14}],[15,{armReach:0.2,armUp:-0.1,lean:0.15,legBackX:-8,legFwdX:10}],[20,{lean:0.1,legBackX:-6,legFwdX:8}]],
    dsmash: [[1,{armReach:0.6,armUp:-0.5,crouch:0.8,lean:0.3}],[4,{armReach:0.6,armUp:-0.5,crouch:0.8,lean:0.3}],[7,{armReach:0.9,armUp:-0.6,crouch:0.8,lean:0.3}],[8,{armReach:1,armUp:-0.6,crouch:0.8,lean:0.3}],[17,{armReach:1,armUp:-0.6,crouch:0.8,lean:0.3}],[21,{armReach:0.9,armUp:-0.6,crouch:0.8,lean:0.3}],[35,{armReach:0.9,armUp:-0.6,crouch:0.8,lean:0.3}],[42,{armReach:0.7,armUp:-0.5,crouch:0.7,lean:0.25}],[51,{armReach:0.6,armUp:-0.4,crouch:0.6,lean:0.2}]],
    dthrow: [[25,{armUp:-0.1,lean:0.1}],[29,{armUp:-0.1,lean:0.1}]],
    dtilt: [[1,{armReach:0.4,armUp:-0.5,crouch:0.7,lean:0.25}],[6,{armReach:0.4,armUp:-0.5,crouch:0.7,lean:0.25}],[11,{armReach:0.9,armUp:-0.5,crouch:0.7,lean:0.25}],[12,{armReach:0.9,armUp:-0.5,crouch:0.7,lean:0.25}],[25,{armReach:0.9,armUp:-0.5,crouch:0.7,lean:0.25}],[39,{armReach:0.9,armUp:-0.5,crouch:0.7,lean:0.25}],[45,{armReach:0.4,armUp:-0.5,crouch:0.7,lean:0.25}],[52,{armReach:0.3,armUp:-0.3,crouch:0.6,lean:0.2}]],
    fair: [[1,{armReach:0.3,armUp:0.3,lean:0.05}],[5,{armReach:0.1,armUp:1,lean:-0.05}],[9,{armReach:0.8,armUp:-0.2,lean:0.1}],[10,{armReach:1,armUp:-0.4,lean:0.16}],[12,{armReach:1,armUp:-0.4,lean:0.16}],[21,{armReach:0.2,armUp:-0.1,lean:0.05}]],
    fsmash: [[1,{armReach:-0.8,armUp:0.1,crouch:0.1,lean:-0.08}],[6,{armReach:-0.8,armUp:0.1,crouch:0.1,lean:-0.08}],[12,{armReach:-0.6,armUp:0.1,lean:0.1,legBackX:-4,legFwdX:8}],[13,{armReach:1,armUp:-0.3,lean:0.16,legBackX:-4,legFwdX:8}],[15,{armReach:1,armUp:-0.4,lean:0.16,legBackX:-4,legFwdX:8}],[29,{armReach:0.4,armUp:-0.2,lean:0.1}]],
    fthrow: [[1,{armReach:0.5,armUp:0.5,crouch:0.6,lean:0.3}],[7,{armReach:0.7,armUp:0.1,crouch:0.6,lean:0.3}],[13,{armReach:0.8,armUp:-0.3,crouch:0.6,lean:0.35}],[14,{armReach:0.8,armUp:-0.3,crouch:0.6,lean:0.35}],[20,{armReach:0.7,armUp:-0.5,crouch:0.6,lean:0.3}],[35,{armReach:0.7,armUp:-0.5,crouch:0.6,lean:0.3}],[49,{armReach:0.6,armUp:-0.4,crouch:0.5,lean:0.25}]],
    ftilt: [[1,{armReach:0.5,armUp:0.1,lean:0.05}],[3,{armReach:0.6,armUp:0.1,lean:0.05}],[4,{armReach:1,armUp:-0.3,lean:0.1}],[5,{armReach:1,armUp:-0.1,lean:0.1}],[6,{armReach:1,armUp:-0.3,lean:0.1}],[8,{armReach:0.2,armUp:-0.1,lean:0.05}]],
    jab: [[1,{armReach:0.5,armUp:0.1,lean:0.05}],[3,{armReach:0.6,armUp:0.1,lean:0.05}],[4,{armReach:1,armUp:-0.3,lean:0.1}],[5,{armReach:1,armUp:-0.1,lean:0.1}],[6,{armReach:1,armUp:-0.3,lean:0.1}],[8,{armReach:0.2,armUp:-0.1,lean:0.05}]],
    nair: [[1,{armReach:0.5,armUp:0.1,lean:0.05}],[3,{armReach:0.6,armUp:0.1,lean:0.05}],[4,{armReach:1,armUp:-0.3,lean:0.1}],[5,{armReach:1,armUp:-0.1,lean:0.1}],[6,{armReach:1,armUp:-0.3,lean:0.1}],[7,{armReach:0.2,armUp:-0.1,lean:0.05}]],
    uair: [[1,{lean:-0.1}],[2,{armReach:0.6,armUp:-0.4,lean:-0.1}],[3,{armReach:1,armUp:0,lean:-0.1}],[4,{armReach:0.3,armUp:1,lean:-0.1,scaleY:1.05}],[6,{armReach:0.1,armUp:1,lean:-0.1,scaleY:1.07}],[8,{armBackUp:0.3,armUp:0.8,lean:-0.12,scaleY:1.05}],[9,{armReach:0.3,armUp:0.2,lean:-0.08}],[13,{lean:-0.08}]],
    upB: [[1,{armReach:0.5,armUp:-0.3,lean:0.14,legBackLift:4,legFwdLift:4,scaleX:1.06,scaleY:0.94,tumble:1.57}],[28,{armReach:0.5,armUp:-0.3,lean:0.14,legBackLift:4,legFwdLift:4,scaleX:1.06,scaleY:0.94,tumble:1.57}]],
    usmash: [[1,{armReach:0.1,armUp:1,lean:-0.08,scaleY:1.06}],[4,{armReach:0.1,armUp:1,lean:-0.08,scaleY:1.06}],[7,{armReach:0.3,armUp:0.5,lean:-0.05}],[8,{armReach:0.2,armUp:-0.2,lean:0}],[28,{armReach:0.4,armUp:0.1,lean:0.05}],[49,{armReach:0.2,armUp:1,lean:-0.1,scaleY:1.05}],[50,{armReach:0.2,armUp:0.9,lean:-0.08}],[60,{armReach:0.4,armUp:0.1,lean:0.05}]],
    uthrow: [[1,{armReach:0.5,armUp:0.5,lean:0.1}],[9,{armReach:0.6,armUp:0.1,lean:0.1}],[18,{armReach:0.3,armUp:0.8,lean:-0.05}],[19,{armReach:0.3,armUp:0.8,lean:-0.05}],[30,{armReach:0.4,armUp:-0.2,lean:0.1}],[47,{armReach:0.3,armUp:-0.2,lean:0.1}]],
    utilt: [[1,{lean:-0.1}],[3,{lean:-0.1}],[5,{armReach:1,armUp:0,lean:-0.1}],[6,{armReach:0.3,armUp:1,lean:-0.1,scaleY:1.05}],[7,{armReach:0.1,armUp:1,lean:-0.06,scaleY:1.06}],[9,{armReach:0.5,armUp:0.8,lean:-0.08,scaleY:1.05}],[10,{armReach:0.3,armUp:0.2,lean:-0.08}],[16,{lean:-0.08}]],
  },
  yoshi: {
    bair: [[1,{armReach:0.3,lean:0.05,legBackLift:4,legBackX:-8}],[5,{armReach:0.2,lean:0.1,legBackLift:2,legBackX:-6}],[10,{armBackReach:0.3,lean:0,legBackLift:4,legBackX:-10}],[11,{armBackReach:0.3,lean:0.02,legBackLift:6,legBackX:-12}],[15,{armBackReach:0.2,lean:0.05,legBackX:-6}],[19,{armBackReach:0.4,lean:0.05,legBackLift:8,legBackX:-14}],[37,{armReach:0.2,lean:0.05,legBackLift:6,legBackX:-6}],[55,{armReach:0.3,lean:0.05}]],
    bthrow: [[1,{armReach:0.6,crouch:0.3,lean:0.1}],[14,{armBackReach:0.6,lean:-0.1}],[28,{armReach:0.8,lean:0.3}],[43,{armReach:0.3,crouch:0.3,lean:0.1}]],
    dair: [[1,{armReach:0.3,lean:0.1,legFwdLift:4}],[8,{armReach:0.2,lean:0.15,legBackLift:-4,legFwdLift:-4}],[15,{armReach:0.2,lean:0.08,legBackLift:-6,legFwdLift:-8}],[16,{armUp:-0.3,lean:0.08,legBackLift:-4,legFwdLift:-8,legFwdX:4}],[28,{armUp:-0.3,lean:0.08,legBackLift:-4,legFwdLift:-8,legFwdX:4}],[41,{armUp:-0.3,lean:0.12,legBackLift:-4,legFwdLift:-10,legFwdX:4}],[48,{armReach:0.3,lean:0.1,legFwdLift:2}],[56,{armReach:0.3,lean:0.05}]],
    dash: [[1,{armReach:0.3,crouch:0.5,lean:0.3}],[5,{armReach:0.3,crouch:0.5,lean:0.3}],[9,{armReach:0.2,crouch:0.5,lean:0.3}],[10,{armReach:0.5,crouch:0.5,lean:0.3,legFwdX:10}],[11,{armReach:0.5,crouch:0.5,lean:0.3,legFwdX:10}],[12,{armReach:0.5,crouch:0.5,lean:0.3,legFwdX:10}],[26,{armReach:0.3,crouch:0.5,lean:0.25}],[40,{armReach:0.3,crouch:0.3,lean:0.1}]],
    downB: [[1,{armReach:0.2,crouch:0.5,lean:0.1}],[4,{armReach:0.2,crouch:0.7,lean:0.1}],[7,{armReach:0.3,bobY:-8,lean:0.1,scaleY:1.05}],[13,{armReach:0.2,bobY:-16,crouch:0.5,scaleY:0.95}],[20,{armReach:0.2,bobY:-6,crouch:0.8}],[27,{armReach:0.2,crouch:0.8,lean:0.2}]],
    dsmash: [[1,{armReach:0.3,crouch:0.1,lean:0.05,legBackX:-8}],[3,{armReach:0.2,crouch:0.5,lean:0.1,legBackLift:8,legBackX:-10}],[6,{armReach:0.2,crouch:0.7,lean:0.1,legBackX:-10}],[7,{armReach:0.5,crouch:0.7,lean:0.1,legFwdLift:2,legFwdX:12}],[14,{armBackReach:0.3,crouch:0.7,lean:-0.05,legBackX:-10}],[22,{armBackReach:0.5,crouch:0.7,lean:-0.08,legBackLift:2,legBackX:-12}],[35,{armReach:0.3,crouch:0.5,lean:0.1}],[49,{armReach:0.3,crouch:0.2,lean:0.05}]],
    dthrow: [[1,{armReach:0.6,crouch:0.3,lean:0.1}],[14,{armReach:0.8,armUp:0.6,crouch:0.4,lean:0.25}],[28,{armReach:0.5,crouch:0.4,lean:0.3,tumble:1.5}],[43,{armReach:0.3,crouch:0.3,lean:0.1}]],
    dtilt: [[1,{armReach:0.3,crouch:0.6,lean:0.2,legBackX:-8}],[4,{armReach:0.2,crouch:0.6,lean:0.2,legBackLift:6,legBackX:-10}],[7,{armReach:0.2,crouch:0.7,lean:0.2,legBackX:-10}],[8,{armReach:0.4,crouch:0.7,lean:0.2,legFwdX:12}],[9,{armReach:0.4,crouch:0.7,lean:0.2,legFwdX:12}],[10,{armReach:0.4,crouch:0.7,lean:0.2,legFwdX:12}],[16,{armReach:0.3,crouch:0.6,lean:0.2}],[23,{armReach:0.3,crouch:0.4,lean:0.1}]],
    fair: [[1,{armReach:0.3,lean:0.05,legFwdLift:4}],[8,{armReach:0.2,armUp:0.5,lean:-0.16}],[15,{armReach:0.2,armUp:0.3,lean:-0.2}],[16,{armReach:0.4,armUp:0.6,lean:0.1}],[18,{armReach:0.5,armUp:0.1,lean:0.24,legFwdLift:4,legFwdX:8}],[20,{armReach:0.3,armUp:-0.6,lean:0.3,legFwdX:8}],[31,{armReach:0.2,armUp:-0.2,lean:0.2}],[43,{armReach:0.3,lean:0.05}]],
    fsmash: [[1,{armReach:0.2,armUp:0.1,lean:0.05}],[7,{armReach:-0.3,armUp:-0.2,crouch:0.15,lean:-0.22,legBackX:-6}],[13,{armReach:-0.2,armUp:-0.2,crouch:0.15,lean:-0.2}],[14,{armReach:-0.2,armUp:-0.3,lean:0.26,legFwdX:12,scaleY:0.97}],[15,{armReach:-0.2,armUp:-0.3,lean:0.26,legFwdX:12,scaleY:0.97}],[16,{armReach:-0.2,armUp:-0.3,lean:0.26,legFwdX:12,scaleY:0.97}],[34,{armReach:0.2,armUp:-0.2,crouch:0.3,lean:0.15}],[52,{armReach:0.3,armUp:0.2,lean:0.05}]],
    fthrow: [[1,{armReach:0.6,crouch:0.3,lean:0.1}],[13,{armReach:0.8,lean:0.2}],[26,{armReach:0.5,lean:0.25}],[39,{armReach:0.3,crouch:0.2,lean:0.1}]],
    ftilt: [[1,{armReach:0.3,lean:0.05,legBackLift:2,legBackX:-12}],[2,{armReach:0.3,lean:0.05,legBackX:-10}],[4,{armReach:0.2,armUp:0.5,lean:0.05,legBackX:-8}],[5,{armReach:0.3,armUp:0.5,lean:0.2,legFwdLift:2,legFwdX:16}],[6,{armReach:0.3,armUp:0.5,lean:0.2,legFwdLift:2,legFwdX:16}],[7,{armReach:0.3,armUp:0.5,lean:0.2,legFwdLift:2,legFwdX:16}],[18,{armReach:0.3,lean:0.1,legBackX:-8}],[29,{armReach:0.3,lean:0.05}]],
    jab: [[1,{armReach:0.3,lean:0.1,legFwdLift:6,legFwdX:12}],[2,{armReach:0.3,lean:0.1,legFwdX:6}],[3,{armReach:0.3,lean:0.1,legFwdLift:6,legFwdX:12}],[10,{armReach:0.2,lean:0.05,legFwdLift:16,legFwdX:8}],[17,{armReach:0.3,lean:0.05}]],
    nair: [[1,{armReach:0.2,lean:0.14,legBackX:-8,legFwdLift:6,legFwdX:20}],[3,{armReach:0.2,lean:0.14,legBackX:-8,legFwdLift:6,legFwdX:20}],[4,{armReach:0.2,lean:0.14,legBackX:-8,legFwdLift:6,legFwdX:20}],[12,{armReach:0.2,lean:0.14,legBackX:-8,legFwdLift:6,legFwdX:20}],[25,{armReach:0.2,lean:0.14,legBackX:-8,legFwdLift:6,legFwdX:20}],[44,{armReach:0.3,lean:0.05}]],
    neutralB: [[1,{armReach:0.2,crouch:0.3,lean:0.1}],[10,{armReach:0.4,crouch:0.3,lean:0.15}],[19,{armReach:0.8,crouch:0.3,lean:0.2}],[22,{armReach:1,crouch:0.3,lean:0.2}],[27,{armReach:0.8,crouch:0.3,lean:0.15}],[41,{armReach:0.3,crouch:0.2,lean:0.05}]],
    uair: [[1,{armBackUp:0.2,armUp:0.2,lean:0.05,legFwdLift:4}],[2,{armBackUp:0.3,lean:0.1,legFwdLift:4}],[4,{armBackUp:0.5,lean:0.15,legFwdLift:4}],[5,{armBackUp:0.6,armUp:0.2,lean:0.2,legFwdLift:4}],[6,{armBackUp:0.6,armUp:0.2,lean:0.2,legFwdLift:4}],[21,{armBackUp:0.3,lean:0.05,legFwdLift:4}],[36,{armReach:0.3,lean:0.05}]],
    usmash: [[1,{armReach:0.3,lean:0.05,legFwdLift:4}],[5,{armReach:0.2,crouch:0.5,lean:0.05,scaleX:1.06,scaleY:0.95}],[10,{armReach:0.2,lean:-0.1,legFwdLift:10}],[11,{armUp:0.3,lean:-0.14,legBackLift:8,legFwdLift:22,legFwdX:6,scaleY:1.05}],[12,{armUp:0.3,lean:-0.25,legBackLift:8,legFwdLift:22,legFwdX:6,scaleY:1.05}],[13,{armUp:0.3,lean:-0.25,legBackLift:8,legFwdLift:22,legFwdX:6,scaleY:1.05}],[29,{armReach:0.3,lean:0.1,legFwdLift:4}],[46,{armReach:0.3,lean:0.05}]],
    uthrow: [[1,{armReach:0.6,crouch:0.3,lean:0.1}],[14,{armReach:0.3,armUp:1,lean:-0.1}],[28,{armReach:0.2,armUp:0.9,lean:-0.05}],[43,{armReach:0.3,crouch:0.3,lean:0.1}]],
    utilt: [[1,{armReach:0.3,lean:0.05,legBackX:-8}],[4,{armReach:0.2,crouch:0.4,lean:0.1,legBackX:-10}],[7,{armReach:0.2,crouch:0.4,lean:0.1,legBackLift:8,legBackX:-10}],[8,{armReach:0.2,lean:0.1,legBackLift:14,legBackX:-8}],[11,{armReach:0.2,lean:-0.1,legBackLift:16,legBackX:-6}],[15,{armReach:0.3,lean:0.15,legBackLift:8,legFwdX:6}],[23,{armReach:0.3,crouch:0.4,lean:0.1}],[31,{armReach:0.3,lean:0.05}]],
  },
};
// 投げの解放フレーム (frames.release)。投げは解放後のフォロースルーのみ使う。
export const THROW_RELEASE_F: Record<string, Record<string, number>> = {
  bowser: {b:19,d:35,f:36,u:21},
  donkeyKong: {b:15,d:19,u:14},
  falcon: {b:12,d:21,f:13,u:12},
  fox: {b:10,d:34,f:11,u:7},
  ganondorf: {b:12,d:23,f:11,u:11},
  kazuya: {b:46,d:34,f:11,u:14},
  kirby: {b:41,d:58,f:45,u:58},
  krool: {b:32,d:40,f:28,u:67},
  link: {b:14,d:24,f:13,u:28},
  mario: {b:44,d:18,f:13,u:18},
  marth: {b:19,d:20,f:18,u:13},
  pikachu: {b:26,d:29,f:30,u:16},
  samus: {b:12,d:21,f:16,u:16},
  steve: {b:24,d:20,f:14,u:19},
  yoshi: {b:20,d:25,f:15,u:13},
};
// END GENERATED TABLE

/** キーフレーム列の実効ポーズ (それまでの全キーフレームのマージ) を作る。 */
function accumulateTo(list: KeyframeList, upTo: number): KeyframePose {
  const acc: KeyframePose = {};
  for (let j = 0; j <= upTo; j++) Object.assign(acc, list[j][1]);
  return acc;
}

/**
 * キーフレーム列を進行フレーム (60fps) で線形補間する。範囲外は端でクランプ。
 * 末尾切れ (S-M8/§C-5): 最後のキーフレームが技の総フレームより早い技 (スティーブ
 * 7技・カービィ11技・フォックス横B・ヨッシー下Bなど20技) は、後隙の間ずっと
 * 最後のポーズで固まってしまう。後隙のポーズは空き (＝ニュートラルと同じ) の
 * はずなので、最後のキーフレームを過ぎたら 6F かけてニュートラルへ戻す。
 * scaleY/scaleX は中立値が 1 のため (p-1) をフェードする。
 */
function interpList(list: KeyframeList, frameF: number): KeyframePose {
  const n = list.length;
  if (frameF <= list[0][0]) return { ...list[0][1] };
  if (frameF >= list[n - 1][0]) {
    const last = accumulateTo(list, n - 1);
    const over = frameF - list[n - 1][0];
    const FADE_F = 6;
    if (over >= FADE_F) return {};
    const s = 1 - over / FADE_F;
    const out: KeyframePose = {};
    (Object.keys(last) as (keyof KeyframePose)[]).forEach((k) => {
      const v = last[k];
      if (v === undefined) return;
      if (k === "scaleY" || k === "scaleX") out[k] = 1 + (v - 1) * s;
      else out[k] = v * s;
    });
    return out;
  }
  let i = 0;
  while (i < n - 2 && list[i + 1][0] <= frameF) i++;
  const f0 = list[i][0];
  const f1 = list[i + 1][0];
  const acc0 = accumulateTo(list, i);
  const acc1 = accumulateTo(list, i + 1);
  const t = (frameF - f0) / Math.max(1, f1 - f0);
  const out: KeyframePose = {};
  const keys = new Set([...Object.keys(acc0), ...Object.keys(acc1)]) as Set<keyof KeyframePose>;
  keys.forEach((k) => {
    const a = acc0[k];
    const b = acc1[k];
    if (a === undefined && b === undefined) return;
    if (a === undefined) { out[k] = b; return; }
    if (b === undefined) { out[k] = a; return; }
    out[k] = a + (b - a) * t;
  });
  return out;
}

/**
 * 攻撃の進行フレームでのポーズを返す。データが無い技は null (従来の3表へ)。
 * @param frameF 攻撃開始からのゲームフレーム (f.attack.t * 60)。
 * @param air 空中で始めた必殺ワザ (grounded === false) なら空中版の表を優先する。
 */
export function interpAttackPose(charId: string, kind: string, frameF: number, air = false): KeyframePose | null {
  const byKind = FIGHTER_KEYFRAMES[charId];
  if (!byKind) return null;
  let list: KeyframeList | undefined;
  if (air) list = byKind[kind + "Air"];
  if (!list) list = byKind[kind];
  if (!list || list.length === 0) return null;
  return interpList(list, frameF);
}

/**
 * 投げの振り抜きポーズ。flashFrameF は解放からの経過フレーム (0.35 秒のフラッシュ)。
 * 解放フレームを加えてフォロースルーのキーフレームで補間する。データが無ければ null。
 */
export function interpThrowPose(
  charId: string,
  dir: "up" | "down" | "fwd" | "back",
  flashFrameF: number,
): KeyframePose | null {
  const dirKey = dir === "up" ? "u" : dir === "down" ? "d" : dir === "fwd" ? "f" : "b";
  const kind = dir === "up" ? "uthrow" : dir === "down" ? "dthrow" : dir === "fwd" ? "fthrow" : "bthrow";
  const list = FIGHTER_KEYFRAMES[charId]?.[kind];
  if (!list || list.length === 0) return null;
  const releaseF = THROW_RELEASE_F[charId]?.[dirKey] ?? 0;
  return interpList(list, flashFrameF + releaseF);
}

// ===== 非攻撃状態のポーズ (§42 状態別ポーズ。2026-11-15) =====
// 攻撃技の 1F キーフレームとは別に、待機・歩行・走行・ジャンプ・落下・
// シールド・しゃがみ・やられ・発射・崖つかまり・気絶の基本姿勢を表で持つ。
// 値は描画専用 (computeFighterAnim が状態ごとに読む)。SmashWiki の
// 非攻撃 GIF は待機・歩きの一部しか揃っていないため (SMASH_FRAMES §9:
// SSBU<Char>Idle1.gif / <Char>WalkSSBU.gif のみ確認)、今回は表＋状態別
// トランスフォームで実装し、GIF からの抽出は今後の較正用に残す。
// 既定値は全 15 キャラ共通。キャラ別に目立つ差があるものだけ上書きする。
// 規約: lean 正 = 前傾、armReach 正 = 腕を前に、crouch 1 = 最大にしゃがむ。
export type StatePoseId =
  | "idle" | "walk" | "run" | "jump" | "fall"
  | "shield" | "crouch" | "hurt" | "launch" | "ledge" | "dizzy";

export const STATE_POSE_DEFAULTS: Record<StatePoseId, KeyframePose> = {
  idle: { armReach: 0.3, armBackReach: 0.1, lean: 0.02, scaleY: 1, legFwdX: 3, legBackX: -3 },
  walk: { lean: 0.12, armReach: 0.35, armBackReach: -0.35, crouch: 0.1, scaleY: 1.02 },
  run: { lean: 0.22, armReach: 0.8, armBackReach: -0.8, crouch: 0.15, scaleY: 1.03 },
  jump: { lean: 0.14, armUp: 0.9, legFwdLift: 12, legBackLift: 9, legFwdX: 3, legBackX: -3, scaleY: 1.12, scaleX: 0.94 },
  fall: { lean: 0.12, armReach: 0.7, armBackReach: 0.7, legFwdLift: -5, legBackLift: -5, legFwdX: 4, legBackX: -2, scaleY: 1.06, scaleX: 0.98 },
  shield: { crouch: 0.55, armReach: 0.85, armBackReach: 0.85, armUp: 0.35, lean: 0.05 },
  crouch: { crouch: 1, lean: 0.18, armReach: -0.3, armBackReach: -0.3, legFwdX: 8, legBackX: -4 },
  hurt: { lean: -0.3, armUp: 0.7, armReach: 0.4, armBackReach: 0.3, legFwdLift: 6, legBackLift: 6, scaleY: 1.03 },
  launch: { lean: -0.34, armUp: 1, armReach: 0.6, armBackReach: 0.6, legFwdLift: 10, legBackLift: 10, scaleY: 1.06 },
  ledge: { armUp: 1, armReach: 0.25, armBackReach: 0.25, legFwdLift: 8, legBackLift: 8, lean: -0.18, scaleY: 0.96 },
  dizzy: { lean: -0.1, armUp: 0.5, armReach: 0.3, scaleY: 1.02 },
};

export const STATE_POSES: Record<StatePoseId, Record<string, KeyframePose>> = {
  idle: {
    bowser: { lean: 0.1, armReach: 0.4 },
    donkeyKong: { lean: 0.08, armReach: 0.35 },
    krool: { lean: 0.08 },
    ganondorf: { lean: -0.05, armReach: 0.4 },
    link: { armReach: 0.4, armUp: 0.1 },
    marth: { armReach: 0.4 },
    kirby: { lean: 0, scaleY: 1.03 },
    yoshi: { lean: 0.06, scaleY: 1.02 },
    pikachu: { lean: 0.04, scaleY: 1.02 },
    kazuya: { lean: 0.06 },
    steve: { armReach: 0.35 },
    samus: { lean: 0.04, armReach: 0.35 },
    falcon: { lean: 0.05 },
    fox: { lean: 0.03 },
  },
  walk: {
    falcon: { lean: 0.16 },
    fox: { lean: 0.15 },
    bowser: { lean: 0.1, crouch: 0.2 },
    kirby: { lean: 0.08, scaleY: 1.02 },
    yoshi: { lean: 0.14 },
  },
  run: {
    falcon: { lean: 0.26, armReach: 0.9, armBackReach: -0.9 },
    fox: { lean: 0.25 },
    bowser: { lean: 0.18, crouch: 0.25 },
    kirby: { lean: 0.14, scaleY: 1.02 },
    yoshi: { lean: 0.24 },
    pikachu: { lean: 0.24 },
  },
  jump: {
    kirby: { scaleY: 1.06, armUp: 1, lean: 0.05 },
    bowser: { lean: 0.2, scaleY: 1.08 },
    yoshi: { armUp: 0.7, legFwdLift: 10 },
    pikachu: { armUp: 1, scaleY: 1.14 },
    link: { armUp: 1, lean: 0.1 },
    donkeyKong: { lean: 0.18, legFwdLift: 10 },
  },
  fall: {
    kirby: { armReach: 0.9, armBackReach: 0.9, lean: 0.06 },
    bowser: { lean: 0.16 },
    fox: { lean: 0.16 },
  },
  shield: {
    link: { armReach: 0.9, armBackReach: 0.9 },
    bowser: { crouch: 0.5 },
    kirby: { crouch: 0.6 },
  },
  crouch: {
    bowser: { lean: 0.12 },
    kirby: { lean: 0.1, scaleY: 0.98 },
    donkeyKong: { lean: 0.14 },
    yoshi: { lean: 0.14 },
  },
  hurt: {
    bowser: { lean: -0.24 },
    kirby: { lean: -0.36 },
    donkeyKong: { lean: -0.26 },
    krool: { lean: -0.26 },
  },
  launch: {
    bowser: { lean: -0.28 },
    kirby: { lean: -0.4 },
  },
  ledge: {
    bowser: { lean: -0.14 },
    pikachu: { scaleY: 0.98 },
    kirby: { scaleY: 0.98 },
  },
  dizzy: {
    kirby: { lean: -0.06 },
    bowser: { lean: -0.14 },
  },
};

/**
 * 非攻撃状態の実効ポーズ (既定値 + キャラ別上書き)。常にポーズを返す
 * (未登録のキャラは既定値のまま)。動的な位相 (歩行の足の振りなど) は
 * computeFighterAnim 側でこの値を土台に重ねる。
 */
export function interpStatePose(charId: string, state: StatePoseId): KeyframePose {
  return { ...STATE_POSE_DEFAULTS[state], ...(STATE_POSES[state]?.[charId] ?? {}) };
}
