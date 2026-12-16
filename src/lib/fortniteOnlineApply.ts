// フォートナイト Plan B：スナップショット→ローカル GameState 反映層。
// 2026-11-25・オンライン神改善ラウンド C班（Plan B 土台）。
//
// サーバー権威のため、オンライン中はローカルの updateGame を回さない。
// 代わりに 20Hz の FortniteOnlineSnapshot（fortniteOnlineNet.ts 経由）を
// state.player / state.bots[0] へ写す。人間プレイヤーはボットと同じ
// FighterState として扱う（isBot=false の FighterState を state.bots[0]
// に入れる。描画・カメラ・HUD はボットと同じ経路で動く）。
// 位置・向き・体力・武器・スコアはすべてスナップショットが決める。
// クライアントは入力（FortniteOnlineInput）を送るだけ。
"use client";
import { createWeaponInstance, getWeapon } from "./fortniteCombat";
import type {
  DuelFirstTo,
  FighterState,
  FortniteOnlineFighterSnap,
  FortniteOnlineInput,
  FortniteOnlineSnapshot,
  GameState,
} from "./fortniteTypes";

/** FortniteGame.tsx の組み立て済み p.input からオンライン入力を作る。 */
export interface OnlineLocalInput {
  moveX: number;
  moveZ: number;
  yaw: number;
  pitch: number;
  firing: boolean;
  jump: boolean;
  sprint: boolean;
  reload: boolean;
  aiming?: boolean;
  crouchHeld?: boolean;
  /** 1..6 の武器切替パルス（オンラインは 1..2 だけ有効。0 = 変更なし）。 */
  slot: number;
}

export function buildOnlineInput(local: OnlineLocalInput): FortniteOnlineInput {
  return {
    moveX: Math.max(-1, Math.min(1, local.moveX)),
    moveZ: Math.max(-1, Math.min(1, local.moveZ)),
    yaw: local.yaw,
    pitch: local.pitch,
    firing: !!local.firing,
    jump: !!local.jump,
    sprint: !!local.sprint,
    reload: !!local.reload,
    aiming: !!local.aiming,
    crouchHeld: local.crouchHeld,
    slot: local.slot === 1 || local.slot === 2 ? local.slot : 0,
  };
}

/** Keep one-shot controls until the next successful 20 Hz send. Level inputs
 * (movement, aim, fire) still reflect the newest frame, not stale values. */
export class FortniteOnlineInputBuffer {
  private reload = false;
  private slot = 0;

  sample(local: OnlineLocalInput): FortniteOnlineInput {
    const input = buildOnlineInput(local);
    this.reload ||= input.reload;
    if (input.slot !== 0) this.slot = input.slot;
    return { ...input, reload: this.reload, slot: this.slot };
  }

  clear(): void {
    this.reload = false;
    this.slot = 0;
  }
}

/** スナップショット1人分をローカルの FighterState へ写す。 */
function applyFighterSnap(state: GameState, f: FighterState, s: FortniteOnlineFighterSnap): void {
  // サーバーの y=0 は平坦アリーナの地面。ローカルのデュエルアリーナは
  // 地形の高さがあるため heightAt を足して描く（相対位置は変わらない。
  // fortniteOnlineServer.js の注記どおり）。
  const groundY = state.world.heightAt(s.pos.x, s.pos.z);
  f.pos = { x: s.pos.x, y: groundY + s.pos.y, z: s.pos.z };
  f.yaw = s.yaw;
  f.hp = s.hp;
  f.shield = s.shield;
  f.alive = s.alive;
  f.kills = s.kills;
  f.crouching = s.crouching;
  f.aiming = s.aiming;
  // TSC-FIX（親・2026-11-26）：FighterState に firing は無い。
  // ローカルエンジンは f.input.firing を読む（fortniteEngine.ts:2524）。
  f.input.firing = s.firing;
  f.grounded = s.grounded;
  // 武器：スロットの中身（defId・残弾）を写す。defId が変わったら
  // インスタンスを作り直す（描画は slots[currentSlot] の有無で銃／
  // ツルハシを切り替える）。予備弾は現スロットの弾種分だけ写す。
  f.currentSlot = s.currentSlot;
  for (let i = 0; i < s.slots.length; i++) {
    const ss = s.slots[i];
    if (!ss) {
      f.slots[i] = null;
      continue;
    }
    const cur = f.slots[i];
    if (!cur || cur.defId !== ss.defId) {
      try {
        f.slots[i] = createWeaponInstance(ss.defId);
      } catch {
        f.slots[i] = null;
      }
    }
    if (f.slots[i]) f.slots[i]!.ammoInMag = ss.ammoInMag;
  }
  if (s.weaponDefId) {
    try {
      const def = getWeapon(s.weaponDefId);
      f.ammo = { ...f.ammo, [def.ammoType]: s.ammoReserve };
    } catch {
      // 未知の武器 defId は無視する（HUD の予備弾だけ古いまま）。
    }
  }
}

/**
 * スナップショットを GameState へ反映する（毎フレーム、最新の1件だけ）。
 * - duel（スコア・ラウンド・フェーズ・カウントダウン）は既存の duel HUD
 *   が読む場所へ写す。online の "waiting" は DuelPhase に無いため
 *   "countdown" に寄せ、待機表示は呼び出し側の onlineWaiting で出す。
 * - 自分は state.player、相手は state.bots[0]（isBot=false の人間）。
 * - キルフィードはスナップショットの最新5件で置き換える。
 * - phase "ended" なら state.phase="ended" にし、勝者を入れる
 *   （ループの既存の endToResult 呼び出しが結果画面を出す）。
 */
export function applyOnlineSnapshot(
  state: GameState,
  snap: FortniteOnlineSnapshot,
  mySlot: 0 | 1,
): void {
  const peerSlot = mySlot === 0 ? 1 : 0;
  const mySnap = snap.fighters[mySlot];
  const peerSnap = snap.fighters[peerSlot];
  const duel = state.duel;
  if (duel) {
    duel.phase = snap.phase === "waiting" ? "countdown" : snap.phase;
    duel.countdownLeft = snap.countdownLeft;
    duel.respawnLeft = snap.respawnLeft;
    duel.round = snap.round;
    duel.firstTo = snap.firstTo as DuelFirstTo;
    duel.playerScore = snap.scores[mySlot];
    duel.rivalScore = snap.scores[peerSlot];
    duel.winnerId =
      snap.winnerId === null
        ? null
        : snap.winnerSlot === mySlot
          ? state.player.id
          : (state.bots[0]?.id ?? null);
  }
  if (mySnap) applyFighterSnap(state, state.player, mySnap);
  const peer = state.bots[0];
  if (peer && peerSnap) {
    // 人間プレイヤーはボットと同じ FighterState（isBot=false）。
    peer.isBot = false;
    peer.name = peerSnap.name;
    applyFighterSnap(state, peer, peerSnap);
  }
  state.killFeed = snap.killFeed.map((e) => ({ ...e }));
  state.time = snap.time;
  if (mySnap) {
    state.stats.kills = mySnap.kills;
    state.stats.damageDealt = mySnap.damageDealt;
    state.stats.survivalTime = snap.time;
  }
  if (snap.phase === "ended") {
    state.phase = "ended";
    state.winnerId =
      snap.winnerId === null
        ? null
        : snap.winnerSlot === mySlot
          ? state.player.id
          : (state.bots[0]?.id ?? null);
    // #20 (2026-12-11 日次スイープ): 対決終了時の順位を入れる。以前は placement が
    // 書かれず、FortniteGame.tsx のフォールバック (aliveCount) で両者 #1 になっていた。
    // winnerSlot が無い場合 (引き分け等) は触らず、従来のフォールバックに任せる。
    if (typeof snap.winnerSlot === "number") {
      state.stats.placement = snap.winnerSlot === mySlot ? 1 : 2;
    }
  }
}
