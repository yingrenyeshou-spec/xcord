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

/** 補間表示用の相手位置サンプル（ローカル座標・受信時刻）。 */
export interface PeerSample {
  x: number;
  y: number;
  z: number;
  yaw: number;
  atMs: number;
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

/**
 * オンライン1v1の相手表示補間。
 * サーバーは20Hzで位置を送るため、そのまま置くと横移動がカクつく。
 * 直近3件のサンプルを持ち、表示時刻を少し遅らせて（既定100ms）
 * 2件の間を補間する。表示だけに使い、HP・命中・勝敗などの判定は
 * サーバーの最新値のまま（applyOnlineSnapshot が決める）。
 * リスポーン・ラウンド切替・死亡・ワープ級の跳びではリセットし、
 * 古い位置から滑ってこないようにする。
 */
export class FortnitePeerInterpolator {
  private samples: PeerSample[] = [];
  private round: number | null = null;

  constructor(private readonly delayMs = 100) {}

  reset(): void {
    this.samples = [];
    this.round = null;
  }

  push(
    pos: { x: number; y: number; z: number },
    yaw: number,
    atMs: number,
    opts: { alive: boolean; round: number },
  ): void {
    if (!opts.alive || (this.round !== null && opts.round !== this.round)) {
      this.reset();
      this.round = opts.round;
      if (!opts.alive) return;
    }
    this.round = opts.round;
    const last = this.samples[this.samples.length - 1];
    if (last) {
      const jump = Math.hypot(pos.x - last.x, pos.z - last.z);
      // リスポーン等のワープ（50msで30m超）や長い無音の後は補間しない。
      if (jump > 30 || atMs - last.atMs > 500) this.samples = [];
    }
    this.samples.push({ x: pos.x, y: pos.y, z: pos.z, yaw, atMs });
    if (this.samples.length > 3) this.samples.shift();
  }

  /** 表示用に補間した位置・向き。サンプルが無ければ null（最新値をそのまま使う）。 */
  sample(nowMs: number): { x: number; y: number; z: number; yaw: number } | null {
    const s = this.samples;
    if (s.length === 0) return null;
    const renderAt = nowMs - this.delayMs;
    if (renderAt <= s[0].atMs || s.length === 1) {
      const f = s[0];
      return { x: f.x, y: f.y, z: f.z, yaw: f.yaw };
    }
    for (let i = 1; i < s.length; i++) {
      if (renderAt <= s[i].atMs) {
        const a = s[i - 1];
        const b = s[i];
        const span = Math.max(1, b.atMs - a.atMs);
        const t = Math.max(0, Math.min(1, (renderAt - a.atMs) / span));
        return {
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          z: a.z + (b.z - a.z) * t,
          yaw: lerpAngle(a.yaw, b.yaw, t),
        };
      }
    }
    const f = s[s.length - 1];
    return { x: f.x, y: f.y, z: f.z, yaw: f.yaw };
  }
}
