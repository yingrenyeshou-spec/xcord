"use client";
// ローカル対戦の描画補間 (2本目: 動きのつなぎ基盤)。
//
// 背景: シミュレーションは fighterEngine の固定ステップ (STEP = 1/120 秒) で
// 進むが、ローカル対戦の描画はティック後の状態をそのまま描いていた。そのため
// 120Hz の画面では同じ絵が 2 回出て二重に見え、60Hz の画面では 1 フレームに
// 2 ティック進むため段になり、59Hz 以下では端数のティックが飛ばされてカクつく。
// オンライン対戦だけはスナップショット補間 (fighterNet.sampleOnlineDisplay →
// FighterOnline.lerpOnlineState) を持っており、ローカルと見た目が食い違っていた。
//
// ここではローカルでも同じ「前ティックと現ティックの間を描く」補間を行う。
//   alpha = stepRemainder / STEP   (0 = 直前のティック、1 = 今のティック)
// 位置 (x, y) だけを補間する。向き・状態・技の経過フレームは今のティックの値を
// そのまま使う (オンラインの lerpOnlineState と同じ方針)。
//
// 判定・ダメージ・速度などシミュレーションの値には一切触れない。描画の直前に
// オブジェクトの x/y を書き換え、描画後に元へ戻す (書き換えたまま次ティックを
// 回すと物理が壊れるため、restore を必ず呼ぶ)。
import type { MatchState } from "./fighterEngine";

/** 固定ステップ (秒)。fighterEngine.ts の `const STEP = 1 / 120;` (stepMatch の
    直前) と同値。engine 側を変えたらここも合わせる (補間の alpha 計算にだけ使う)。 */
export const DISPLAY_STEP_SECONDS = 1 / 120;

/** 前ティックの位置 (fighters / projectiles / items 共通)。 */
export type DisplayPose = {
  id: number;
  x: number;
  y: number;
  /** 復活台の残り時間 (>0 = 復活演出中)。復活台の着地で 260px 跳ぶため、
      復活中と復活明けの 1 ティックは補間しない。 */
  respawn: number;
};

/** 1 ティックの移動がこれを超えたら補間しない (復活・ワープ・KO の瞬間)。
    オンラインの lerpOnlineState と同じ 300px。 */
export const DISPLAY_INTERP_MAX_JUMP = 300;

/** 書き換えた x/y を戻すための控え。毎フレームの確保を避けて再利用する。 */
type SavedPose = { obj: { x: number; y: number } | null; x: number; y: number };
const savedScratch: SavedPose[] = [];
let savedCount = 0;

function pushSaved(obj: { x: number; y: number }, x: number, y: number): void {
  const slot = savedScratch[savedCount] ?? (savedScratch[savedCount] = { obj: null, x: 0, y: 0 });
  slot.obj = obj;
  slot.x = x;
  slot.y = y;
  savedCount += 1;
}

/** ファイターの現在位置を控える (stepMatch の前に呼ぶ)。out は再利用する。 */
export function captureFighterPoses(state: MatchState, out: DisplayPose[]): void {
  const fs = state.fighters;
  for (let i = 0; i < fs.length; i++) {
    const f = fs[i];
    const p = out[i] ?? (out[i] = { id: 0, x: 0, y: 0, respawn: 0 });
    p.id = f.id;
    p.x = f.x;
    p.y = f.y;
    p.respawn = f.respawn;
  }
  out.length = fs.length;
}

/** 飛び道具の現在位置を控える (stepMatch の前に呼ぶ)。 */
export function captureProjectilePoses(state: MatchState, out: DisplayPose[]): void {
  const ps = state.projectiles;
  for (let i = 0; i < ps.length; i++) {
    const pr = ps[i];
    const p = out[i] ?? (out[i] = { id: 0, x: 0, y: 0, respawn: 0 });
    p.id = pr.id;
    p.x = pr.x;
    p.y = pr.y;
  }
  out.length = ps.length;
}

function lerpInto(prev: DisplayPose | undefined, obj: { id: number; x: number; y: number }, alpha: number, respawnNow = 0): void {
  if (!prev || prev.id !== obj.id) return;
  // 復活演出中・復活明けは位置が大きく飛ぶため補間しない (台上の降下は描画側が持つ)。
  if (prev.respawn > 0 || respawnNow > 0) return;
  const dx = obj.x - prev.x;
  const dy = obj.y - prev.y;
  // 大きな移動 (復活・ワープ) は補間せず現在値のまま描く (線が伸びない)。
  if (Math.abs(dx) > DISPLAY_INTERP_MAX_JUMP || Math.abs(dy) > DISPLAY_INTERP_MAX_JUMP) return;
  if (dx === 0 && dy === 0) return;
  pushSaved(obj, obj.x, obj.y);
  obj.x = prev.x + dx * alpha;
  obj.y = prev.y + dy * alpha;
}

/**
 * ファイターと飛び道具の x/y を alpha で補間した値に差し替える。
 * 戻り値の restore() を描画後に必ず呼ぶこと (呼ばないと次ティックの物理が壊れる)。
 * alpha は 0〜1 に丸める。alpha >= 1 と前位置が無いときは何もしない。
 */
export function applyLocalDisplayInterp(
  state: MatchState,
  fighterPrev: DisplayPose[],
  projectilePrev: DisplayPose[],
  alpha: number,
): () => void {
  savedCount = 0;
  const a = Math.min(1, Math.max(0, alpha));
  if (a >= 1 || (fighterPrev.length === 0 && projectilePrev.length === 0)) return () => {};
  for (let i = 0; i < state.fighters.length; i++) {
    const f = state.fighters[i];
    lerpInto(fighterPrev[i], f, a, f.respawn);
  }
  for (let i = 0; i < state.projectiles.length; i++) lerpInto(projectilePrev[i], state.projectiles[i], a);
  const count = savedCount;
  return () => {
    for (let i = count - 1; i >= 0; i--) {
      const s = savedScratch[i];
      if (s.obj) {
        s.obj.x = s.x;
        s.obj.y = s.y;
        s.obj = null;
      }
    }
    savedCount = 0;
  };
}
