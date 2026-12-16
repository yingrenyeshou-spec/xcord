// リアルタイム字幕の音声認識ライフサイクル管理。
//
// 2026-12-17 実機報告「字幕: 再開中…で一生字幕出ねえ」への対策。
// 旧実装は onerror（network / audio-capture / 未知のエラー）→ onend で
// 無条件に status を "restarting" に上書きし、失敗回数の上限も無かったため、
// 認識が即死し続ける環境では「再開中…」のまま無限ループして原因も見えなかった。
//
// このコントローラの約束:
// - 「再開中…」は実際に再開待ちの短い間だけ。エラー時は原因別の状態を出す。
// - 連続失敗には上限があり、上限で止まって再開ボタン（手動）へ誘導する。
// - start() 後に onstart が来ない／マイク入力が始まらない固着は
//   ウォッチドッグで検知し、インスタンスを作り直して再試行する。
// - 実験的APIの phrases が原因で即死する環境では、phrases 無しで再試行する。
// - 同じ認識インスタンスを使い回さない（エラー後に wedged になる Chrome 対策）。

export type CaptionRecognitionStatus =
  | "off"
  | "starting"
  | "listening"
  | "restarting"
  | "blocked" // マイク許可なし（not-allowed / service-not-allowed）
  | "network" // 認識サーバーに接続できない
  | "audio" // マイクが見つからない・使えない（audio-capture）
  | "unsupported" // ブラウザ非対応
  | "error"; // その他（言語非対応・固着・未知のエラー）

export interface CaptionRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  phrases?: unknown;
  start: () => void;
  stop: () => void;
  abort?: () => void;
  onstart: (() => void) | null;
  onaudiostart: (() => void) | null;
  onresult: ((ev: unknown) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
}

export interface CaptionRecognitionControllerOptions {
  // usePhrases=false のときは実験的API（phrases）を付けずに作ること。
  createRecognition: (usePhrases: boolean) => CaptionRecognitionLike;
  onResult: (ev: unknown) => void;
  onStatus: (status: CaptionRecognitionStatus, errorCode: string) => void;
  // 上限まで失敗して自動再開を止めたとき（status は原因別）。
  onGiveUp: (status: CaptionRecognitionStatus, errorCode: string) => void;
  maxConsecutiveFailures?: number;
  watchdogMs?: number; // start() → onstart の上限
  audioWatchdogMs?: number; // onstart → onaudiostart/onresult の上限
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => number;
  clearTimer?: (id: number) => void;
}

const TERMINAL_STATUSES: ReadonlySet<CaptionRecognitionStatus> = new Set([
  "blocked",
  "network",
  "audio",
  "unsupported",
  "error",
]);

export function captionStatusForError(errorCode: string): CaptionRecognitionStatus {
  if (errorCode === "not-allowed" || errorCode === "service-not-allowed") return "blocked";
  if (errorCode === "network") return "network";
  if (errorCode === "audio-capture") return "audio";
  return "error";
}

export class CaptionRecognitionController {
  private readonly opts: Required<
    Pick<CaptionRecognitionControllerOptions, "maxConsecutiveFailures" | "watchdogMs" | "audioWatchdogMs">
  > &
    CaptionRecognitionControllerOptions;
  private intent = false;
  private generation = 0;
  private rec: CaptionRecognitionLike | null = null;
  private restartTimer: number | null = null;
  private watchdogTimer: number | null = null;
  private errorEndTimer: number | null = null;
  private failures = 0;
  private lastError = "";
  private phrasesDisabled = false;
  private startedAt = 0;
  private sawResult = false;
  private status: CaptionRecognitionStatus = "off";

  constructor(options: CaptionRecognitionControllerOptions) {
    this.opts = {
      maxConsecutiveFailures: 6,
      watchdogMs: 5000,
      audioWatchdogMs: 10000,
      ...options,
    };
  }

  get active(): boolean {
    return this.intent;
  }

  get currentStatus(): CaptionRecognitionStatus {
    return this.status;
  }

  /** 開始（手動再開もこれ）。既に動いている場合は二重開始せず false。 */
  start(): boolean {
    if (this.intent) return false;
    this.intent = true;
    this.failures = 0;
    this.lastError = "";
    this.phrasesDisabled = false;
    this.launch(false);
    return true;
  }

  stop(): void {
    this.intent = false;
    this.generation += 1;
    this.clearTimers();
    const rec = this.rec;
    this.rec = null;
    if (rec) {
      rec.onstart = null;
      rec.onaudiostart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort ? rec.abort() : rec.stop();
      } catch {
        // 既に止まっている場合は無視
      }
    }
    this.setStatus("off", "");
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  private setTimer(fn: () => void, ms: number): number {
    return this.opts.setTimer ? this.opts.setTimer(fn, ms) : window.setTimeout(fn, ms);
  }

  private clearTimer(id: number | null): void {
    if (id === null) return;
    if (this.opts.clearTimer) this.opts.clearTimer(id);
    else window.clearTimeout(id);
  }

  private clearTimers(): void {
    this.clearTimer(this.restartTimer);
    this.clearTimer(this.watchdogTimer);
    this.clearTimer(this.errorEndTimer);
    this.restartTimer = null;
    this.watchdogTimer = null;
    this.errorEndTimer = null;
  }

  private setStatus(status: CaptionRecognitionStatus, errorCode: string): void {
    this.status = status;
    this.opts.onStatus(status, errorCode);
  }

  private launch(isRestart: boolean): void {
    if (!this.intent) return;
    const gen = ++this.generation;
    this.startedAt = 0;
    this.sawResult = false;
    let rec: CaptionRecognitionLike;
    try {
      rec = this.opts.createRecognition(!this.phrasesDisabled);
    } catch {
      this.handleFailure("create-failed", gen);
      return;
    }
    this.rec = rec;
    // エラー後の再試行中も「再開中…」ではなく原因を表示し続ける。
    this.setStatus(
      isRestart && this.lastError ? captionStatusForError(this.lastError) : isRestart ? "restarting" : "starting",
      this.lastError,
    );

    rec.onstart = () => {
      if (gen !== this.generation || !this.intent) return;
      this.startedAt = this.now();
      this.clearTimer(this.watchdogTimer);
      this.setStatus("listening", "");
      // onstart だけ来てマイク入力が始まらない固着を見張る。
      this.watchdogTimer = this.setTimer(() => {
        if (gen !== this.generation || !this.intent) return;
        this.handleFailure("audio-timeout", gen);
      }, this.opts.audioWatchdogMs);
    };
    rec.onaudiostart = () => {
      if (gen !== this.generation || !this.intent) return;
      this.clearTimer(this.watchdogTimer);
      this.watchdogTimer = null;
      this.setStatus("listening", "");
    };
    rec.onresult = (ev) => {
      if (gen !== this.generation || !this.intent) return;
      this.sawResult = true;
      this.failures = 0;
      this.lastError = "";
      this.clearTimer(this.watchdogTimer);
      this.watchdogTimer = null;
      this.setStatus("listening", "");
      this.opts.onResult(ev);
    };
    rec.onerror = (ev) => {
      if (gen !== this.generation || !this.intent) return;
      const code = ev?.error || "unknown";
      if (code === "not-allowed" || code === "service-not-allowed") {
        this.giveUp("blocked", code, gen);
        return;
      }
      this.lastError = code;
      // 原因をすぐ表示する。直後に来る onend で「再開中…」に上書きしない。
      if (code !== "no-speech" && code !== "aborted") {
        this.setStatus(captionStatusForError(code), code);
      }
      // onerror の後に onend が来ないブラウザでも詰まらないよう保険を掛ける。
      this.clearTimer(this.errorEndTimer);
      this.errorEndTimer = this.setTimer(() => {
        if (gen !== this.generation || !this.intent) return;
        this.handleEnd(gen);
      }, 1500);
    };
    rec.onend = () => {
      if (gen !== this.generation || !this.intent) return;
      this.handleEnd(gen);
    };

    try {
      rec.start();
    } catch {
      // InvalidStateError でも「聞き取り中」とは見なさない。作り直して再試行する。
      this.handleFailure("start-failed", gen);
      return;
    }
    // start() 後に onstart が来ない固着を見張る。
    this.clearTimer(this.watchdogTimer);
    this.watchdogTimer = this.setTimer(() => {
      if (gen !== this.generation || !this.intent) return;
      this.handleFailure("start-timeout", gen);
    }, this.opts.watchdogMs);
  }

  private handleEnd(gen: number): void {
    if (gen !== this.generation || !this.intent) return;
    this.clearTimer(this.errorEndTimer);
    this.errorEndTimer = null;
    this.clearTimer(this.watchdogTimer);
    this.watchdogTimer = null;
    const ranMs = this.startedAt ? this.now() - this.startedAt : 0;
    const code = this.lastError;
    this.rec = null;

    // 十分長く動いた後の終了（無音タイムアウト等）は正常。再開する。
    if (this.sawResult || ranMs >= 8000 || (code === "no-speech" && ranMs >= 3000) || (!code && ranMs >= 3000)) {
      this.failures = 0;
      this.lastError = "";
      this.scheduleRestart(150, "restarting", "");
      return;
    }
    this.handleFailure(code || "ended-early", gen);
  }

  private handleFailure(code: string, gen: number): void {
    if (gen !== this.generation || !this.intent) return;
    this.clearTimers();
    const rec = this.rec;
    this.rec = null;
    if (rec) {
      rec.onstart = null;
      rec.onaudiostart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort ? rec.abort() : rec.stop();
      } catch {
        // 無視
      }
    }
    this.lastError = code;
    // phrases が原因の即死かもしれないので、次回から phrases 無しにする。
    if (!this.phrasesDisabled && code !== "no-speech") {
      this.phrasesDisabled = true;
    }
    this.failures += 1;
    if (this.failures >= this.opts.maxConsecutiveFailures) {
      this.giveUp(captionStatusForError(code), code, gen);
      return;
    }
    const delay = Math.min(8000, 400 * 2 ** (this.failures - 1));
    // 待っている間も「再開中…」ではなく原因を表示する。
    this.scheduleRestart(delay, captionStatusForError(code), code);
  }

  private scheduleRestart(delay: number, status: CaptionRecognitionStatus, code: string): void {
    this.setStatus(status, code);
    this.clearTimer(this.restartTimer);
    this.restartTimer = this.setTimer(() => {
      this.restartTimer = null;
      if (!this.intent) return;
      this.launch(true);
    }, delay);
  }

  private giveUp(status: CaptionRecognitionStatus, code: string, gen: number): void {
    if (gen !== this.generation) return;
    this.intent = false;
    this.generation += 1;
    this.clearTimers();
    const rec = this.rec;
    this.rec = null;
    if (rec) {
      rec.onstart = null;
      rec.onaudiostart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort ? rec.abort() : rec.stop();
      } catch {
        // 無視
      }
    }
    this.setStatus(status, code);
    this.opts.onGiveUp(status, code);
  }
}

export function isTerminalCaptionStatus(status: CaptionRecognitionStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}
