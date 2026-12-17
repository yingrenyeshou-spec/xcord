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

/** O-NEW198: 片道遅延補正の上限 (ms)。サーバーの遅延 D の上限 12tick
 * (100ms) と同じ値。これを超える RTT では D 自体が頭打ちになるため、
 * 補正だけを際限なく大きくしてもバッファ余裕は増えず、RTT の単発
 * スパイクで入力刻みが未来へ飛んで実効遅延が表示 D より大きくなる
 * だけになる。予測ホライズン (estimatePredictTick) も同じ上限を使う。 */
export const FIGHTER_ONE_WAY_CORRECTION_MAX_MS = 100;
/** O-NEW198: 補正量を増やす速度 (ms/秒)。最初の RTT 計測は試合開始から
 * 約4秒後 (netstats 2秒周期 + ping 往復) に届くため、補正を一気に
 * 入れると入力刻みが片道分だけ跳んで、その1回だけタップ入力が
 * 伸び縮みする。50ms/秒なら片道50msでも約1秒かけて滑らかに寄る
 * (刻みの進みは実時間の最大1.05倍で、サーバーの入力キューに穴は
 * ほぼ開かない)。 */
export const FIGHTER_ONE_WAY_CORRECTION_RISE_MS_PER_SEC = 50;
/** O-NEW198: 補正量を減らす速度 (ms/秒)。減らす側は「刻みが未来に
 * いる = 実効遅延が表示 D より大きい」状態の解消なので増やす側より
 * 速くするが、実時間より速くは戻さない (100ms/秒 = 刻みの進みは
 * 実時間の最低0.9倍。単調増加と両立し、同じ刻みへの上書きが
 * 続く状態にならない)。 */
export const FIGHTER_ONE_WAY_CORRECTION_FALL_MS_PER_SEC = 100;

/** O-NEW198: 測定済み RTT (サーバー計測の p90) から片道補正の目標値を
 * 求める。未計測・不正値は null (呼び出し側は直前の目標を保持する。
 * 0 に落とすと計測の欠け1回で補正が抜けて刻みが後戻り方向に動く)。
 * 片道 = RTT/2 の仮定はサーバーの D 決定式・予測と同じ。 */
export function oneWayCorrectionTargetMs(rttMs: number | null | undefined): number | null {
  if (typeof rttMs !== "number" || !Number.isFinite(rttMs) || rttMs < 0) return null;
  return Math.min(FIGHTER_ONE_WAY_CORRECTION_MAX_MS, rttMs / 2);
}

/** O-NEW198: 適用中の片道補正量を目標へ dtMs 分だけ寄せる (ジッタ対策の
 * スルーレート制限)。netstats は2秒周期で p90 が跳ねることがあるため、
 * 目標の跳ねをそのまま刻みに反映しない。dtMs は呼び出し側で上限を
 * かけること (タブ停止明けに一気に寄せない)。 */
export function advanceOneWayCorrectionMs(appliedMs: number, targetMs: number, dtMs: number): number {
  const applied = Math.min(FIGHTER_ONE_WAY_CORRECTION_MAX_MS, Math.max(0, appliedMs || 0));
  const target = Math.min(FIGHTER_ONE_WAY_CORRECTION_MAX_MS, Math.max(0, targetMs || 0));
  const dt = Math.max(0, dtMs || 0);
  if (target > applied) {
    return Math.min(target, applied + (FIGHTER_ONE_WAY_CORRECTION_RISE_MS_PER_SEC * dt) / 1000);
  }
  return Math.max(target, applied - (FIGHTER_ONE_WAY_CORRECTION_FALL_MS_PER_SEC * dt) / 1000);
}

/** O-NEW198: 入力に付ける推定サーバーティック (整数)。
 * スナップショットは生成から片道遅延分だけ遅れて届くため、受信後の
 * 経過時間だけでなく片道補正量も足して「送信時点のサーバー現在
 * tick」に合わせる。これが無いと刻みは送信時点で既に片道分古く、
 * サーバーの遅延バッファ (D = 遅い方の片道 + 16ms) の余裕が消えて
 * 到着即適用になり、表示遅延 D と実効遅延が約16msずれる。 */
export function estimateInputTick(snapTick: number, snapAtMs: number, nowMs: number, oneWayMs: number): number {
  const oneWay = Math.min(FIGHTER_ONE_WAY_CORRECTION_MAX_MS, Math.max(0, oneWayMs || 0));
  return snapTick + Math.floor(Math.max(0, nowMs - snapAtMs + oneWay) / FIGHTER_PREDICT_TICK_MS);
}

/** 推定サーバーティック。currTick/currAt = 最新スナップショットの tick・到着時刻。
 * rttMs/2 は片道遅延の分（スナップショット生成時点まで遡る）。
 * O-NEW198: 片道分は入力刻みと同じ上限で頭打ちにする (RTT スパイクで
 * 予測ホライズンと記録刻みだけが未来へ飛ぶのを防ぐ)。 */
export function estimatePredictTick(currTick: number, currAt: number, now: number, rttMs: number): number {
  const oneWay = oneWayCorrectionTargetMs(rttMs) ?? 0;
  return currTick + Math.max(0, (now - currAt + oneWay) / FIGHTER_PREDICT_TICK_MS);
}

// ---------------------------------------------------------------------------
// オンライン軽量化 (2026-12-15 本番統合): スナップショット補間バッファ。
// 上のクライアント予測 (自分のキャラ) とは独立で、相手・全体表示の補間を担う。
// 従来方式 (FighterOnline.tsx の prev/curr 2枚 + 到着間隔 span で alpha 計算) の問題:
// - span が到着間隔そのものなので、ジッタで補間速度が速くなったり遅くなったりする。
// - スナップショットが遅れると alpha=1 で凍結し、次が来た瞬間にワープする。
// - K が固定 (サーバー値) のため、ジッタが大きい回線では凍結が頻発し、
//   ジッタが小さい回線では必要以上に古い画面を表示する。
// 本モジュール:
// - alpha はサーバーティック基準で計算する (到着ジッタに速度が引っ張られない)。
// - 直近8枚のリングバッファから表示ティックを挟む2枚を選ぶ (遅延・欠落に強い)。
// - K はジッタ実測で適応する (上げるのは速く、下げるのは遅く = ヒステリシス)。
// - 最新スナップショットより先は短時間だけ外挿し、凍結→ワープを緩和する。
// - 予測外れの補正はオフセットを指数減衰させて滑らかに吸収する。
// 入力遅延 D はサーバーが決めるため、ここでは表示遅延 K の適応と補間品質
// だけを改善する (入力遅延は増やさない)。
/** サーバー sim の1ティック (120Hz)。 */
export const FIGHTER_STEP_MS = 1000 / 120;
/** スナップショット周期 (30Hz)。 */
export const FIGHTER_SNAP_MS = 100 / 3;

const BUFFER_SIZE = 8;
/** 外挿の上限 (スナップショット間隔に対する比)。0.5 = 約16.7ms 先まで。 */
const MAX_EXTRAPOLATE_RATIO = 0.5;
/** 表示遅延 K の下限 (ms)。補間ペアを常に確保できる最小値。 */
const DISPLAY_MIN_MS = 50;
/** ジッタが無いときにサーバー K から差し引く余裕 (ms)。画面がその分新しくなる。 */
const DISPLAY_SLACK_MS = 24;
/** K を上げる速度 (ms/秒)。ジッタ悪化には即応する。 */
const DISPLAY_ATTACK_MS_PER_SEC = 240;
/** K を下げる速度 (ms/秒)。振動防止のためゆっくり戻す。 */
const DISPLAY_RELEASE_MS_PER_SEC = 10;

export type SnapshotSample<T> = {
  prev: T;
  curr: T;
  /** prev→curr の補間係数。1超は外挿 (最大 1.5)。 */
  alpha: number;
  /** 外挿しているティック数 (0 = 補間範囲内)。 */
  extrapolateTicks: number;
  /** 現在の表示遅延 K (ms)。 */
  displayMs: number;
};

type Slot<T> = { tick: number; at: number; state: T | null };

/** スナップショットのリングバッファ + ジッタ適応の表示遅延 + ティック基準補間。
 * 描画フレームごとに sample() を呼ぶ。alloc はコンストラクタ時だけ。 */
export class SnapshotBuffer<T> {
  private slots: Slot<T>[] = [];
  private head = 0; // 次に書く位置
  private count = 0;
  private newestTick = -1;
  private lastArrivalAt = -1;
  private jitterEmaMs = 0;
  /** tick → 到着時刻の換算オフセット推定 (at - tick*STEP)。最小値寄りに追従する。 */
  private offsetEstMs = 0;
  private hasOffset = false;
  private serverDisplayMs = 74;
  private displayMs = 74;
  private lastSampleAt = -1;

  constructor() {
    for (let i = 0; i < BUFFER_SIZE; i++) this.slots.push({ tick: -1, at: 0, state: null });
  }

  reset() {
    this.head = 0;
    this.count = 0;
    this.newestTick = -1;
    this.lastArrivalAt = -1;
    this.jitterEmaMs = 0;
    this.hasOffset = false;
    this.displayMs = this.serverDisplayMs;
    this.lastSampleAt = -1;
    for (const s of this.slots) { s.tick = -1; s.state = null; }
  }

  /** サーバーが通知する表示遅延 K (fighter:delay / netstats)。適応の基準値。 */
  setServerDisplayMs(ms: number) {
    if (Number.isFinite(ms) && ms > 0) this.serverDisplayMs = ms;
  }

  /** 現在のジッタ推定 (ms)。到着間隔の 33.3ms からのずれ EMA。 */
  get jitterMs(): number {
    return this.jitterEmaMs;
  }

  /** 現在の適応済み表示遅延 K (ms)。 */
  get currentDisplayMs(): number {
    return this.displayMs;
  }

  /** スナップショットを追加する。古い/重複ティックは捨てて false を返す。 */
  push(tick: number, atMs: number, state: T): boolean {
    if (tick <= this.newestTick) return false;
    if (this.lastArrivalAt >= 0) {
      const interval = atMs - this.lastArrivalAt;
      if (interval > 0 && interval < 1000) {
        const dev = Math.abs(interval - FIGHTER_SNAP_MS);
        this.jitterEmaMs = this.jitterEmaMs === 0 ? dev : this.jitterEmaMs + (dev - this.jitterEmaMs) * 0.15;
      }
    }
    this.lastArrivalAt = atMs;
    const offset = atMs - tick * FIGHTER_STEP_MS;
    if (!this.hasOffset) {
      this.offsetEstMs = offset;
      this.hasOffset = true;
    } else if (offset < this.offsetEstMs) {
      // 早く届いた = 遅延が小さい側の証拠。速く追従する。
      this.offsetEstMs += (offset - this.offsetEstMs) * 0.5;
    } else {
      // 遅れて届いた分はジッタの可能性が高い。ゆっくり追従する。
      this.offsetEstMs += (offset - this.offsetEstMs) * 0.02;
    }
    const slot = this.slots[this.head];
    slot.tick = tick;
    slot.at = atMs;
    slot.state = state;
    this.head = (this.head + 1) % BUFFER_SIZE;
    if (this.count < BUFFER_SIZE) this.count += 1;
    this.newestTick = tick;
    return true;
  }

  private slotAt(age: number): Slot<T> {
    // age 0 = 最新、1 = 1つ前 …
    return this.slots[(this.head - 1 - age + BUFFER_SIZE * 2) % BUFFER_SIZE];
  }

  /** ジッタ実測から表示遅延 K の目標値を求める。 */
  private targetDisplayMs(): number {
    const jitterMargin = Math.min(60, this.jitterEmaMs * 1.5);
    const target = this.serverDisplayMs - DISPLAY_SLACK_MS + jitterMargin;
    return Math.max(DISPLAY_MIN_MS, Math.min(this.serverDisplayMs + 60, target));
  }

  /** 表示時刻 nowMs における補間ペアと alpha を out に書く。
   * スナップショットが1枚も無ければ false。 */
  sample(nowMs: number, out: SnapshotSample<T>): boolean {
    if (this.count === 0) return false;
    // K の適応: 上げるのは速く、下げるのは遅く (ヒステリシスで振動防止)。
    if (this.lastSampleAt >= 0) {
      const dtSec = Math.min(0.1, Math.max(0, (nowMs - this.lastSampleAt) / 1000));
      const target = this.targetDisplayMs();
      if (target > this.displayMs) {
        this.displayMs = Math.min(target, this.displayMs + DISPLAY_ATTACK_MS_PER_SEC * dtSec);
      } else if (target < this.displayMs) {
        this.displayMs = Math.max(target, this.displayMs - DISPLAY_RELEASE_MS_PER_SEC * dtSec);
      }
    }
    this.lastSampleAt = nowMs;
    out.displayMs = this.displayMs;

    const newest = this.slotAt(0);
    if (this.count === 1 || !this.hasOffset) {
      out.prev = newest.state as T;
      out.curr = newest.state as T;
      out.alpha = 1;
      out.extrapolateTicks = 0;
      return true;
    }
    // 表示ティック: 到着時刻が now-K になるティック。
    const targetTick = (nowMs - this.displayMs - this.offsetEstMs) / FIGHTER_STEP_MS;
    if (targetTick >= newest.tick) {
      // 最新より先: 短時間だけ外挿して凍結→ワープを緩和する。
      const prev = this.slotAt(1);
      const spanTicks = Math.max(1, newest.tick - prev.tick);
      const over = targetTick - newest.tick;
      out.prev = prev.state as T;
      out.curr = newest.state as T;
      out.alpha = 1 + Math.min(MAX_EXTRAPOLATE_RATIO, over / spanTicks);
      out.extrapolateTicks = over;
      return true;
    }
    // targetTick を挟むペアを探す (新しい方から走査。最大8枚)。
    for (let age = 1; age < this.count; age++) {
      const curr = this.slotAt(age - 1);
      const prev = this.slotAt(age);
      if (prev.tick <= targetTick) {
        const spanTicks = Math.max(1, curr.tick - prev.tick);
        out.prev = prev.state as T;
        out.curr = curr.state as T;
        out.alpha = Math.min(1, Math.max(0, (targetTick - prev.tick) / spanTicks));
        out.extrapolateTicks = 0;
        return true;
      }
    }
    const oldest = this.slotAt(this.count - 1);
    out.prev = oldest.state as T;
    out.curr = oldest.state as T;
    out.alpha = 0;
    out.extrapolateTicks = 0;
    return true;
  }
}

/** 予測外れ時のスムーズ補正。表示位置にオフセットを足し、指数減衰で
 * 権威位置へ寄せる (ワープ感の削減)。大きなずれ (復活・撃墜) は即座に合わせる。 */
export class CorrectionSmoother {
  private ox = 0;
  private oy = 0;
  /** 減衰の時定数 (ms)。小さいほど速く追いつく。 */
  private tauMs: number;
  /** これを超えるずれは補正せず即座に合わせる (px)。 */
  private snapPx: number;

  constructor(tauMs = 70, snapPx = 140) {
    this.tauMs = tauMs;
    this.snapPx = snapPx;
  }

  reset() {
    this.ox = 0;
    this.oy = 0;
  }

  /** 外挿で表示していた位置と権威位置の誤差 (権威 - 表示) を登録する。
   * 表示は権威 + オフセットで描くため、オフセットに -誤差を積む。 */
  addError(authoritativeMinusDisplayedX: number, authoritativeMinusDisplayedY: number) {
    if (Math.abs(authoritativeMinusDisplayedX) > this.snapPx || Math.abs(authoritativeMinusDisplayedY) > this.snapPx) {
      this.ox = 0;
      this.oy = 0;
      return;
    }
    this.ox -= authoritativeMinusDisplayedX;
    this.oy -= authoritativeMinusDisplayedY;
    // 積み過ぎ防止 (連続外挿でも上限を超えない)。
    this.ox = Math.max(-this.snapPx, Math.min(this.snapPx, this.ox));
    this.oy = Math.max(-this.snapPx, Math.min(this.snapPx, this.oy));
  }

  /** dtMs 経過分だけオフセットを減衰させ、現在のオフセットを out に書く。 */
  advance(dtMs: number, out: { x: number; y: number }) {
    const k = Math.exp(-Math.max(0, dtMs) / this.tauMs);
    this.ox *= k;
    this.oy *= k;
    if (Math.abs(this.ox) < 0.05) this.ox = 0;
    if (Math.abs(this.oy) < 0.05) this.oy = 0;
    out.x = this.ox;
    out.y = this.oy;
  }
}

/** RTT 実測から遅延フレーム D を決める (サーバー側 fighterComputeDelayFrames の
 * 改善案。クライアントは D を決められないため、表示推定とサーバー申し送り用)。
 * - 代表値は p90 (外れ値1回で跳ねない)。
 * - ジッタ (p90-p50) の半分を余裕として足す (上限24ms)。ジッタが大きい回線では
 *   ドロップ→緊急+1F の連鎖を先回りで防ぐ。
 * - 上げるのは即座、下げるのは前回変更から5秒以上経って1Fずつ (ヒステリシス)。
 * サンプルが無ければ current をそのまま返す。 */
export function computeDelayFrames(
  rttSamplesMs: readonly number[],
  current: number,
  lastChangeAtMs: number,
  nowMs: number,
): { delayFrames: number; changed: boolean } {
  const samples = rttSamplesMs.filter((v) => Number.isFinite(v) && v >= 0 && v <= 10000);
  if (samples.length === 0) return { delayFrames: current, changed: false };
  const sorted = [...samples].sort((a, b) => a - b);
  const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
  const p50 = pct(0.5);
  const p90 = pct(0.9);
  const oneWay = p90 / 2;
  const jitterMargin = Math.min(24, Math.max(0, (p90 - p50) / 2));
  const computed = Math.max(2, Math.min(12, Math.ceil((oneWay + 16 + jitterMargin) / FIGHTER_STEP_MS)));
  if (computed > current) return { delayFrames: computed, changed: true };
  if (computed < current && nowMs - lastChangeAtMs >= 5000) {
    return { delayFrames: current - 1, changed: true };
  }
  return { delayFrames: current, changed: false };
}

/** 表示遅延 K (ms) の基準値。サーバー fighterDisplayMs と同じ式。 */
export function displayMsForDelay(delayFrames: number): number {
  return Math.round(delayFrames * FIGHTER_STEP_MS + 41);
}
