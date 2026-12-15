// fighterPerf.ts — ファイター描画の軽量化 (重さ対策 2026-12-07 Team A)。
// FighterGame.tsx / FighterOnline.tsx の両方から使う共有ロジック。
// 描画解像度の FPS 連動 自動スケールと、軽量モード (手動) の永続化。
// 判定・見た目の論理は変えず、画素数 (backing store) だけを変える。

/** 軽量モード (手動) の localStorage キー。ローカル・オンライン共通。 */
export const FIGHTER_LOW_POWER_KEY = "xcord-fighter-low-power";

/** 描画解像度の段階 (backing scale の上限。CSS サイズに対する倍率)。
 *  0: 最高 (DPR 上限 2) / 1: 高 (1.25) / 2: 標準 (1.0) / 3: 軽量 (0.75)。
 *  1280x720 論理に対し、DPR 2 環境では 2560x1440 → 1600x900 → 1280x720 → 960x540。
 *  画素数は 3,686,400 → 1,440,000 → 921,600 → 518,400 (最低で最高の約 1/7)。 */
export const FIGHTER_QUALITY_MAX_SCALES = [2, 1.25, 1, 0.75] as const;
export const FIGHTER_QUALITY_LABELS = ["最高", "高", "標準", "軽量"] as const;

export function loadFighterLowPower(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(FIGHTER_LOW_POWER_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveFighterLowPower(on: boolean): void {
  try {
    localStorage.setItem(FIGHTER_LOW_POWER_KEY, on ? "1" : "0");
  } catch {
    // 保存できなくても描画は続ける。
  }
}

/**
 * rAF の dt から FPS を測り、描画解像度を自動で上げ下げする。
 * 下げ: FPS (EMA) < 45 が 2 秒続いたら 1 段階下げる (最大で軽量まで)。
 * 上げ: FPS (EMA) > 57 が 8 秒続いたら 1 段階上げる (ヒステリシスで往復を防ぐ)。
 * 立ち上げ直後 3 秒は判定しない (フレーム読み込み等のスパイクを踏まない)。
 * タブ復帰直後の巨大 dt (>1s) は無視し、250ms 超は 250ms 扱いにする。
 */
export class FighterQualityScaler {
  readonly baseDpr: number;
  level = 0;
  fpsEma = 60;
  private lowTimer = 0;
  private highTimer = 0;
  private warmup = 0;
  private forcedLow = false;
  private dirty = false;

  constructor(baseDpr: number, forcedLow: boolean) {
    this.baseDpr = Math.max(1, baseDpr || 1);
    this.forcedLow = forcedLow;
    if (forcedLow) this.level = FIGHTER_QUALITY_MAX_SCALES.length - 1;
  }

  /** 現在の backing scale (canvas.width / STAGE_W)。 */
  get scale(): number {
    return Math.min(FIGHTER_QUALITY_MAX_SCALES[this.level] ?? 1, this.baseDpr);
  }

  get fps(): number {
    return this.fpsEma;
  }

  get label(): string {
    return FIGHTER_QUALITY_LABELS[this.level] ?? "?";
  }

  /** 手動の軽量モード。オンで即 最軽量にし、オフで最高に戻す (自動がまた下げる)。 */
  setForcedLow(on: boolean): void {
    if (on === this.forcedLow) return;
    this.forcedLow = on;
    if (on) {
      if (this.level !== FIGHTER_QUALITY_MAX_SCALES.length - 1) {
        this.level = FIGHTER_QUALITY_MAX_SCALES.length - 1;
        this.dirty = true;
      }
    } else {
      if (this.level !== 0) {
        this.level = 0;
        this.dirty = true;
      }
      this.lowTimer = 0;
      this.highTimer = 0;
    }
  }

  /**
   * 毎フレーム呼ぶ。描画解像度を変えるべきとき true
   * (呼び出し側が canvas.width/height を変えて ctx.setTransform し直す)。
   */
  update(dtMs: number): boolean {
    if (this.dirty) {
      this.dirty = false;
      return true;
    }
    if (!(dtMs > 0)) return false;
    if (dtMs > 1000) return false; // タブ復帰直後の巨大 dt は無視
    const dt = Math.min(dtMs, 250);
    const fps = 1000 / dt;
    // EMA (1 フレームあたり 0.08。時定数 ~0.2s)。瞬間スパイクで段階が暴れない。
    this.fpsEma += (fps - this.fpsEma) * 0.08;
    this.warmup += dtMs;
    if (this.warmup < 3000) return false;
    if (this.forcedLow) return false;
    if (this.fpsEma < 45) {
      this.highTimer = 0;
      this.lowTimer += dtMs;
      if (this.lowTimer >= 2000 && this.level < FIGHTER_QUALITY_MAX_SCALES.length - 1) {
        this.level += 1;
        this.lowTimer = 0;
        return true;
      }
    } else if (this.fpsEma > 57) {
      this.lowTimer = 0;
      this.highTimer += dtMs;
      if (this.highTimer >= 8000 && this.level > 0) {
        this.level -= 1;
        this.highTimer = 0;
        return true;
      }
    } else {
      this.lowTimer = 0;
      this.highTimer = 0;
    }
    return false;
  }
}

/**
 * キャッシュ上限 (2026-12-14 描画・重さ改善班)。
 * フレーム画像本体は FighterGame 側で 1200 コマ LRU 済みだが、manifest と
 * 失敗記録は無制限に増えていた (全キャラを眺めるだけで manifest 1316 件分
 * の frames 配列が残る)。試合中キャラ (pin 済み) は keep で守り、それ以外
 * の古いものから捨てる。捨てた manifest は次回使用時に再取得されるだけで
 * 見た目・判定は変わらない。
 */
export const FIGHTER_MANIFEST_CACHE_MAX = 512;
export const FIGHTER_FRAME_FAILED_MAX = 8192;

/** Map/Set が max を超えたら、keep(key) が false の古いキーから捨てる。
 *  挿入順 = 古い順。keep 対象しか残っていない場合は上限超過を許す
 *  (試合中キャラを追放しないため)。捨てた件数を返す。 */
export function evictOldestKeys<K>(
  cache: Map<K, unknown> | Set<K>,
  max: number,
  keep?: (key: K) => boolean,
): number {
  if (cache.size <= max) return 0;
  let evicted = 0;
  for (const key of cache.keys()) {
    if (cache.size <= max) break;
    if (keep && keep(key)) continue;
    cache.delete(key);
    evicted += 1;
  }
  return evicted;
}

// ---------------------------------------------------------------------------
// オンライン回線の軽量パフォーマンス計測 (2026-12-15 本番統合)。
// ホットパス (入力送信 60Hz・スナップショット受信 30Hz) から呼ばれるため、
// 記録はカウンタ加算と EMA 更新だけ (alloc なし・配列 push なし)。
// 集計オブジェクトの生成は getFighterPerf() 呼び出し時だけ。
// 用途: ?netdbg=1 の回線表示の裏付け・「重い/遅い」報告時の数値確認・
// 送信間引きや補間調整が効いているかの検証。
/** スナップショット到着間隔のリングバッファ長 (30Hz で約4秒分)。 */
const SNAP_RING = 120;

let inputSends = 0;
let inputBytes = 0; // ワイヤ上の概算バイト数 (socket.io フレーム込み)
let inputSkipped = 0; // 重複として間引いた送信
let snapshots = 0;
let snapshotsDropped = 0; // 古い/重複ティックとして捨てたスナップショット
let snapIntervalEmaMs = 0; // 到着間隔 EMA
let snapJitterEmaMs = 0; // |間隔 - 33.3ms| の EMA
let lastSnapAtMs = -1;
const snapRing = new Float64Array(SNAP_RING);
let snapRingHead = 0;
let snapRingCount = 0;
let lastRttMs = -1;
let delayFrames = -1;
let displayMs = -1;
let startedAtMs = -1;

function ensureStarted(nowMs: number) {
  if (startedAtMs < 0) startedAtMs = nowMs;
}

/** 入力を1回送ったときに呼ぶ。bytes はワイヤ概算 (fighterNet が桁数から算出)。 */
export function perfRecordInputSend(nowMs: number, bytes: number) {
  ensureStarted(nowMs);
  inputSends += 1;
  inputBytes += bytes;
}

/** 重複送信を間引いたときに呼ぶ。 */
export function perfRecordInputSkip() {
  inputSkipped += 1;
}

/** スナップショットを適用したときに呼ぶ (受信時刻 performance.now())。 */
export function perfRecordSnapshot(nowMs: number) {
  ensureStarted(nowMs);
  snapshots += 1;
  if (lastSnapAtMs >= 0) {
    const interval = nowMs - lastSnapAtMs;
    if (interval > 0 && interval < 1000) {
      snapIntervalEmaMs = snapIntervalEmaMs === 0 ? interval : snapIntervalEmaMs + (interval - snapIntervalEmaMs) * 0.1;
      const dev = Math.abs(interval - 100 / 3);
      snapJitterEmaMs = snapJitterEmaMs === 0 ? dev : snapJitterEmaMs + (dev - snapJitterEmaMs) * 0.1;
      snapRing[snapRingHead] = interval;
      snapRingHead = (snapRingHead + 1) % SNAP_RING;
      if (snapRingCount < SNAP_RING) snapRingCount += 1;
    }
  }
  lastSnapAtMs = nowMs;
}

/** 古い/重複ティックのスナップショットを捨てたときに呼ぶ。 */
export function perfRecordSnapshotDrop() {
  snapshotsDropped += 1;
}

/** サーバーからの回線統計 (fighter:netstats / fighter:delay) を記録する。 */
export function perfRecordNetStats(rttMs: number, delay: number, display: number) {
  if (Number.isFinite(rttMs) && rttMs >= 0) lastRttMs = rttMs;
  if (Number.isFinite(delay) && delay > 0) delayFrames = delay;
  if (Number.isFinite(display) && display > 0) displayMs = display;
}

export type FighterPerfSnapshot = {
  /** 計測開始からの経過秒 */
  elapsedSec: number;
  inputSendsPerSec: number;
  inputBytesPerSec: number;
  inputBytesPerSend: number;
  /** 間引いた重複送信の総数 */
  inputSkipped: number;
  snapshotsPerSec: number;
  snapshotsDropped: number;
  /** スナップショット到着間隔 EMA (ms)。30Hz なら約33.3 */
  snapIntervalMs: number;
  /** 到着間隔のばらつき EMA (ms)。大きいほどジッタが大きい */
  snapJitterMs: number;
  /** 到着間隔 p95 (ms)。直近約4秒分 */
  snapIntervalP95Ms: number;
  rttMs: number;
  delayFrames: number;
  displayMs: number;
};

/** 現在の集計を返す (alloc はこの呼び出し時だけ。HUD 表示・デバッグ用)。 */
export function getFighterPerf(nowMs: number): FighterPerfSnapshot {
  const elapsedSec = startedAtMs < 0 ? 0 : Math.max(0.001, (nowMs - startedAtMs) / 1000);
  let p95 = 0;
  if (snapRingCount > 0) {
    const arr = Array.from(snapRing.subarray(0, snapRingCount)).sort((a, b) => a - b);
    p95 = arr[Math.min(arr.length - 1, Math.ceil(0.95 * arr.length) - 1)];
  }
  return {
    elapsedSec,
    inputSendsPerSec: inputSends / elapsedSec,
    inputBytesPerSec: inputBytes / elapsedSec,
    inputBytesPerSend: inputSends > 0 ? inputBytes / inputSends : 0,
    inputSkipped,
    snapshotsPerSec: snapshots / elapsedSec,
    snapshotsDropped,
    snapIntervalMs: snapIntervalEmaMs,
    snapJitterMs: snapJitterEmaMs,
    snapIntervalP95Ms: p95,
    rttMs: lastRttMs,
    delayFrames,
    displayMs,
  };
}

/** 試合開始時に呼ぶ (前試合の数値を持ち越さない)。 */
export function resetFighterPerf() {
  inputSends = 0;
  inputBytes = 0;
  inputSkipped = 0;
  snapshots = 0;
  snapshotsDropped = 0;
  snapIntervalEmaMs = 0;
  snapJitterEmaMs = 0;
  lastSnapAtMs = -1;
  snapRingHead = 0;
  snapRingCount = 0;
  lastRttMs = -1;
  delayFrames = -1;
  displayMs = -1;
  startedAtMs = -1;
}
