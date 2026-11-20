// リズムゲームの音ズレ調整 (Bluetooth 対応)。
// 判定調整 (judgeOffset) の保存・読み込み、タップ較正の計算、
// Bluetooth 出力の検出をまとめる。rhythmCharts.ts には触らない
// (ずれ全消し第2フェーズの班が所有中) ため、保存キーだけは
// rhythmCharts.ts の RHYTHM_OFFSET_KEY と同じ
// "xcord:rhythm:judge-offset-ms" を使い、既存の保存値をそのまま引き継ぐ。
// 違うのはクランプ範囲だけ (旧 ±200ms → 新 ±300ms)。
// 依存なし・Node でも動く (detectBluetoothOutput だけブラウザ専用)。

/** 判定タイミング調整の localStorage キー (rhythmCharts.ts と同じ)。 */
export const RHYTHM_LATENCY_KEY = "xcord:rhythm:judge-offset-ms";

/** 判定調整の範囲 (ms)。Bluetooth の遅延 (100〜300ms) に対応するため
 * 旧 ±200ms から ±300ms に広げた。+ で判定が早まる
 * (音より早く叩く人向け)、- で判定が遅れる (音より遅く叩く人向け)。 */
export const RHYTHM_LATENCY_MIN = -300;
export const RHYTHM_LATENCY_MAX = 300;

/** 較正タップの受付窓 (ms)。メトロノームのクリックからこの範囲内なら
 * そのクリックへのタップとして採用する。Bluetooth の遅延 (最大 300ms
 * 程度) + 叩くタイミングのばらつきを拾うため 450ms にした。
 * クリック間隔は 500ms なので、順番に照合すれば隣のクリックと
 * 取り違えることはない (matchCalibrationTap を参照)。 */
export const RHYTHM_LATENCY_TAP_WINDOW_MS = 450;
/** 較正タップの早すぎる側の許容 (ms)。クリックよりこれ以上早いタップは
 * 空振り・誤タップとして無視する。 */
export const RHYTHM_LATENCY_TAP_EARLY_MS = 100;

/** 出力遅延がこの値 (ms) 以上なら Bluetooth 等の高遅延出力の
 * 可能性があるとみなす (ヒューリスティック。確実ではない)。
 * 有線出力は通常 50ms 未満、Bluetooth (SBC) は 150〜300ms 程度。 */
export const RHYTHM_LATENCY_BT_LIKELY_MS = 80;

/** 判定調整を範囲内に収める。 */
export function clampLatencyOffset(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  return Math.max(RHYTHM_LATENCY_MIN, Math.min(RHYTHM_LATENCY_MAX, Math.round(ms)));
}

/** 保存された判定調整を読む。壊れていたら 0 を返す。
 * 旧 ±200ms で保存された値もそのまま読む (移行不要)。 */
export function loadLatencyOffset(): number {
  try {
    if (typeof localStorage === "undefined") return 0;
    const v = Number(localStorage.getItem(RHYTHM_LATENCY_KEY) ?? 0);
    if (!Number.isFinite(v)) return 0;
    return clampLatencyOffset(v);
  } catch {
    return 0;
  }
}

/** 判定調整を保存する (範囲外はクランプ)。 */
export function saveLatencyOffset(ms: number): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(RHYTHM_LATENCY_KEY, String(clampLatencyOffset(ms)));
  } catch {
    /* 保存できなくても進む */
  }
}

/** 数値の中央値 (上位中央値。空なら null)。外れ値に強いため
 * タップ較正では平均ではなく中央値を使う。 */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

export interface CalibrationOffset {
  /** 適用すべき判定調整 (ms)。 */
  offsetMs: number;
  /** タップずれの中央値 (ms。+ = 遅く叩いた。出力遅延込み)。 */
  medianDeltaMs: number;
  /** 出力遅延を除いた残りのずれ (ms。Bluetooth のコーデック遅延 +
   * 叩くクセ)。判定調整はこの残りを打ち消す値になる。 */
  residualMs: number;
  /** 較正時に読んだ出力遅延 (ms)。 */
  outputLatencyMs: number;
}

/**
 * タップ較正の結果から判定調整を決める。
 * - deltas: 各タップのずれ (タップ時刻 - クリック時刻。+ = 遅い)。
 * - outputLatencyMs: 較正用 AudioContext の outputLatency
 *   (baseLatency で代用可)。ゲーム中は nowMs() がこの分を既に
 *   差し引いているため、判定調整に含めるのは「出力遅延を除いた残り」
 *   だけにする。含めたままだと出力遅延分を二重に補正して早めに
 *   判定してしまう (旧方式の欠点)。
 * 取得できなかった場合 (Safari 等) は outputLatencyMs = 0 として
 * 旧方式と同じ計算になる。
 */
export function computeCalibrationOffset(
  deltas: readonly number[],
  outputLatencyMs: number,
): CalibrationOffset {
  const med = median(deltas) ?? 0;
  const lat = Number.isFinite(outputLatencyMs) ? Math.max(0, outputLatencyMs) : 0;
  const residual = med - lat;
  return {
    offsetMs: clampLatencyOffset(Math.round(-residual)),
    medianDeltaMs: Math.round(med),
    residualMs: Math.round(residual),
    outputLatencyMs: Math.round(lat),
  };
}

/**
 * 較正タップをクリックに順番に照合する。
 * - clicksMs: クリック時刻の配列 (performance.now() 基準、昇順)。
 * - nextIndex: まだ照合していない最初のクリック。
 * - tapMs: タップ時刻。
 * 叩き損ねたクリックは飛ばし、タップが次のクリックの受付窓
 * ([クリック - 100ms, クリック + 450ms]) に入れば採用する。
 * 従来の「最も近いクリック」との照合では、Bluetooth で 250ms 以上
 * 遅れたタップが次のクリックへの早いタップと取り違えられていた
 * (クリック間隔 500ms の中点が 250ms のため)。
 */
export function matchCalibrationTap(
  clicksMs: readonly number[],
  nextIndex: number,
  tapMs: number,
): { index: number; deltaMs: number } | null {
  let i = Math.max(0, nextIndex);
  while (i < clicksMs.length && tapMs > clicksMs[i] + RHYTHM_LATENCY_TAP_WINDOW_MS) {
    i++;
  }
  if (i >= clicksMs.length) return null;
  if (tapMs < clicksMs[i] - RHYTHM_LATENCY_TAP_EARLY_MS) return null;
  return { index: i, deltaMs: tapMs - clicksMs[i] };
}

// ---- Bluetooth 出力の検出 ----

// Bluetooth 製品の端末名に現れやすい語 (ヒューリスティック)。
// enumerateDevices() のラベルはマイク許可がないと空になるため、
// ラベルが取れない場合は出力遅延の大きさだけで推測する。
// 「確実に Bluetooth」とは言えないため、UI では必ず「可能性」と表示する。
const BLUETOOTH_LABEL_PATTERN =
  /bluetooth|airpods|galaxy buds|pixel buds|freebuds|soundcore|wh-1000|wf-1000|wh-ch|wf-c|beats|bose|jbl|jabra|sennheiser|momentum|soundpeats|earfun|1more|nothing ear|oppo enco|realme buds|redmi buds|honor earbuds|anker|marshall|edifier|technics/i;

/** 端末名が Bluetooth 製品らしいか (ヒューリスティック)。 */
export function isBluetoothLabel(label: string): boolean {
  return BLUETOOTH_LABEL_PATTERN.test(label);
}

export type BluetoothDetectStatus =
  | "bluetooth"
  | "likely-bluetooth"
  | "unknown"
  | "unsupported";

export interface BluetoothDetectResult {
  status: BluetoothDetectStatus;
  /** Bluetooth らしいと判定した端末名 (無ければ null)。 */
  deviceLabel: string | null;
  /** 端末名が 1 件でも取れたか (マイク許可がないとラベルは空)。 */
  labelsAvailable: boolean;
  /** 音声出力デバイスの数。 */
  audioOutputCount: number;
  /** 出力遅延の報告値 (ms。取得できなければ null)。 */
  outputLatencyMs: number | null;
  /** baseLatency の報告値 (ms。取得できなければ null)。 */
  baseLatencyMs: number | null;
  /** unsupported のときの理由。 */
  reason?: string;
}

/**
 * Bluetooth 出力を検出する (ベストエフォート)。
 *
 * 使う材料は 2 つ:
 * 1. navigator.mediaDevices.enumerateDevices() の audiooutput ラベル
 *    (マイク許可がないとラベルは空文字になる。許可は求めない)。
 * 2. AudioContext の outputLatency / baseLatency
 *    (一度レンダリングさせてから読む。レンダリング前は 0 になる)。
 * navigator.bluetooth (Web Bluetooth) は BLE・GATT 専用で、音声用の
 * Classic Bluetooth (A2DP) イヤホンは検出できないため使わない。
 * また outputLatency は Bluetooth のコーデック遅延を含まない場合が
 * あるため、値が小さくても Bluetooth ではないとは言えない。
 * 判定は「bluetooth (端末名が一致)」「likely-bluetooth (出力遅延が
 * 大きい)」「unknown (分からない)」「unsupported (API が無い)」の
 * 4 段階で、確実な検出ではないことを呼び出し側で明示すること。
 */
export async function detectBluetoothOutput(): Promise<BluetoothDetectResult> {
  const unsupported = (reason: string): BluetoothDetectResult => ({
    status: "unsupported",
    deviceLabel: null,
    labelsAvailable: false,
    audioOutputCount: 0,
    outputLatencyMs: null,
    baseLatencyMs: null,
    reason,
  });
  try {
    if (typeof window === "undefined" || typeof navigator === "undefined") {
      return unsupported("この環境では確認できません。");
    }
    const md = navigator.mediaDevices;
    const AC =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!md?.enumerateDevices || !AC) {
      return unsupported("このブラウザでは出力デバイスの確認ができません。");
    }
    // 出力遅延を読む (レンダリングさせないと 0 になるため短い無音を鳴らす)。
    let outputLatencyMs: number | null = null;
    let baseLatencyMs: number | null = null;
    let ctx: AudioContext | null = null;
    try {
      ctx = new AC();
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      g.gain.value = 0.0001;
      osc.connect(g);
      g.connect(ctx.destination);
      const t0 = ctx.currentTime + 0.01;
      osc.start(t0);
      osc.stop(t0 + 0.05);
      await new Promise((resolve) => window.setTimeout(resolve, 250));
      const out = ctx.outputLatency;
      const base = ctx.baseLatency;
      outputLatencyMs = typeof out === "number" && Number.isFinite(out) ? Math.round(out * 1000) : null;
      baseLatencyMs = typeof base === "number" && Number.isFinite(base) ? Math.round(base * 1000) : null;
    } catch {
      /* 遅延が読めなくても端末名だけで判定する */
    } finally {
      if (ctx) void ctx.close().catch(() => {});
    }
    // 音声出力デバイスの列挙 (ラベルはマイク許可がないと空)。
    let audioOutputs: MediaDeviceInfo[] = [];
    try {
      const devices = await md.enumerateDevices();
      audioOutputs = devices.filter((d) => d.kind === "audiooutput");
    } catch {
      audioOutputs = [];
    }
    const labels = audioOutputs.map((d) => d.label).filter((l) => l.length > 0);
    const labelsAvailable = labels.length > 0;
    const matched = labels.find((l) => isBluetoothLabel(l)) ?? null;
    if (matched) {
      return {
        status: "bluetooth",
        deviceLabel: matched,
        labelsAvailable,
        audioOutputCount: audioOutputs.length,
        outputLatencyMs,
        baseLatencyMs,
      };
    }
    if (outputLatencyMs !== null && outputLatencyMs >= RHYTHM_LATENCY_BT_LIKELY_MS) {
      return {
        status: "likely-bluetooth",
        deviceLabel: null,
        labelsAvailable,
        audioOutputCount: audioOutputs.length,
        outputLatencyMs,
        baseLatencyMs,
      };
    }
    return {
      status: "unknown",
      deviceLabel: null,
      labelsAvailable,
      audioOutputCount: audioOutputs.length,
      outputLatencyMs,
      baseLatencyMs,
    };
  } catch {
    return unsupported("確認中にエラーが起きました。");
  }
}
