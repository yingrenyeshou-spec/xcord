// スマブラオンライン：クライアント予測（オンライン神改善ラウンドA班・2026-11-25）。
//
// サーバー権威はそのまま（判定は常にサーバー側）。自分のキャラだけローカルで
// 即シミュレーションし、描画時に自分のファイターの運動学フィールドを予測値に
// 置き換える。相手・相手所有物・ダメージ／ストック／respawn はスナップショット準拠。
// 新スナップショット到着時はベースを置き換え、記録済み入力で再シミュレーション
// （ロールバック再現）するため、自分のキャラが古い位置に引き戻されない。
// 自分のキャラ・自分の入力にはリモート補間や巻き戻しを適用しない。
"use client";
import { EMPTY_INPUT, stepMatch } from "./fighterEngine";
import type { FighterInput, MatchState } from "./fighterEngine";

/** 1ティック = 8.333ms（エンジン120Hz）。 */
export const FIGHTER_PREDICT_TICK_MS = 1000 / 120;
/** 予測ホライズンの上限（ティック）。24ティック = 約200ms。 */
export const FIGHTER_PREDICT_MAX_TICKS = 24;
/** 入力履歴の保持数（60Hz記録で約1秒分）。 */
export const FIGHTER_PREDICT_INPUT_HISTORY = 64;

/** 記録済み入力1件。tick = 推定サーバーティック（60Hz送信時のもの）。 */
export type PredictInputRecord = { tick: number; input: FighterInput };

/** MatchState の深いコピー。スナップショットは socket.io 経由の JSON のため
 * plain data のはず（structuredClone 可）。失敗時は JSON 経由にフォールバック。
 * リプレイ記録は予測では不要なため切る（メモリ膨張防止）。 */
export function cloneMatchState(state: MatchState): MatchState {
  let c: MatchState;
  try {
    c = structuredClone(state) as MatchState;
  } catch {
    c = JSON.parse(JSON.stringify(state)) as MatchState;
  }
  c.recording = false;
  c.replayFrames = [];
  return c;
}

/** 入力履歴へ1件追加する（同じティックの重複は上書き・古いものは捨てる）。 */
export function recordPredictInput(buf: PredictInputRecord[], tick: number, input: FighterInput): void {
  const last = buf[buf.length - 1];
  if (last && last.tick === tick) {
    last.input = { ...input };
    return;
  }
  buf.push({ tick, input: { ...input } });
  while (buf.length > FIGHTER_PREDICT_INPUT_HISTORY) buf.shift();
}

/** 指定ティックをカバーする自分の入力を返す（1記録＝2エンジンティック分。
 * 記録が無ければニュートラル）。 */
export function predictInputAtTick(
  buf: PredictInputRecord[],
  tick: number,
  fallback: FighterInput = EMPTY_INPUT,
): FighterInput {
  let best: FighterInput | null = null;
  for (const r of buf) {
    if (r.tick <= tick) best = r.input;
    else break;
  }
  return best ?? fallback;
}

/** base（スナップショットの state）から toTick まで自分の入力で進めた予測 state を返す。
 * 相手の入力は不明のためニュートラル繰り返し（相手は描画に使わない）。
 * tookDamage = 予測の間に自分のダメージ・ストックが変わった（ファントム被弾の疑い）。 */
export function simulatePredicted(
  base: MatchState,
  myIndex: number,
  buf: PredictInputRecord[],
  fromTick: number,
  toTick: number,
): { state: MatchState; tookDamage: boolean; ticks: number } {
  const n = Math.max(0, Math.min(FIGHTER_PREDICT_MAX_TICKS, Math.round(toTick - fromTick)));
  const s = cloneMatchState(base);
  const baseDamage = s.fighters[myIndex]?.damage ?? 0;
  const baseStocks = s.fighters[myIndex]?.stocks ?? 0;
  const nF = s.fighters.length;
  let done = 0;
  for (let i = 0; i < n; i++) {
    const t = fromTick + i;
    const inputs: FighterInput[] = [];
    for (let f = 0; f < nF; f++) {
      inputs.push(f === myIndex ? predictInputAtTick(buf, t) : EMPTY_INPUT);
    }
    stepMatch(s, FIGHTER_PREDICT_TICK_MS, inputs);
    done++;
    if (s.over) break;
  }
  const me = s.fighters[myIndex];
  const tookDamage = !!me && (me.damage !== baseDamage || me.stocks !== baseStocks);
  return { state: s, tookDamage, ticks: done };
}

/** 表示用 state の自分のファイターだけ、予測側の値で置き換えた新しい state を返す。
 * ダメージ・ストック・HP はスナップショット側を維持する。
 * ガードに引っかかったら null を返す（そのフレームはスナップショット表示のまま）：
 * - 予測でダメージ・ストックが変わった（ファントム被弾の疑い）
 * - 復活中・カウントダウン中・試合終了（予測が意味を持たない場面） */
export function mergePredictedFighter(
  display: MatchState,
  predicted: MatchState,
  myIndex: number,
): MatchState | null {
  const disp = display.fighters[myIndex];
  const pred = predicted.fighters[myIndex];
  if (!disp || !pred) return null;
  if (display.over || display.countdown > 0) return null;
  if (pred.damage !== disp.damage || pred.stocks !== disp.stocks) return null;
  if (disp.respawn > 0 || pred.respawn > 0) return null;
  const merged = { ...pred, damage: disp.damage, stocks: disp.stocks, hp: disp.hp };
  const fighters = display.fighters.slice();
  fighters[myIndex] = merged;
  return { ...display, fighters };
}

/** 推定サーバーティック。currTick/currAt = 最新スナップショットの tick・到着時刻。
 * rttMs/2 は片道遅延の分（スナップショット生成時点まで遡る）。 */
export function estimatePredictTick(currTick: number, currAt: number, now: number, rttMs: number): number {
  return currTick + Math.max(0, (now - currAt + Math.max(0, rttMs) / 2) / FIGHTER_PREDICT_TICK_MS);
}
