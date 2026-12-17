// リアルタイム字幕の音声認識ライフサイクル管理。
//
// 2026-12-17 実機報告「字幕: 再開中…で一生字幕出ねえ」への対策。
// 旧実装は onerror（network / audio-capture / 未知のエラー）→ onend で
// 無条件に status を "restarting" に上書きし、失敗回数の上限も無かったため、
// 認識が即死し続ける環境では「再開中…」のまま無限ループして原因も見えなかった。
//
// このコントローラの約束:
// - 「再開中…」は実際に再開待ちの短い間だけ。エラー時は原因別の状態を出す。
// - 一時的なエラー（network / audio-capture / 固着等）では諦めない。
//   2026-12-17 実機報告「字幕が安定しない」: 連続6回失敗で自動再開を
//   止めていたため、回線の瞬断や無音終了の繰り返しで字幕が永久に
//   消え、手動再開を押すまで戻らなかった。配信中は押せないので、
//   バックオフ上限付きで無限に再試行し、回線が戻れば自動で復帰する。
//   諦めるのはマイク許可なし・言語非対応など再試行で直らないものだけ。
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
  onsoundstart?: (() => void) | null;
  onspeechstart?: (() => void) | null;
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
  // 互換のため残すが、一時的エラーでは上限で諦めない（無限再試行）。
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
  private quickEndStreak = 0;
  private lastError = "";
  private phrasesDisabled = false;
  private startedAt = 0;
  private sawResult = false;
  private status: CaptionRecognitionStatus = "off";

  constructor(options: CaptionRecognitionControllerOptions) {
    this.opts = {
      maxConsecutiveFailures: 6,
      watchdogMs: 5000,
      audioWatchdogMs: 15000,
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
    this.quickEndStreak = 0;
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
      rec.onsoundstart = null;
      rec.onspeechstart = null;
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

  /**
   * 外部イベント（タブが表に戻った・回線復帰・フォーカス）で即時再試行する。
   * バックグラウンドタブではタイマーが強く間引かれるため、再開待ちのまま
   * 字幕が止まって見えることがある。待ちがあれば前倒しし、認識が無ければ始める。
   */
  poke(): void {
    if (!this.intent) return;
    if (this.restartTimer !== null) {
      this.clearTimer(this.restartTimer);
      this.restartTimer = null;
      this.launch(true);
      return;
    }
    if (!this.rec) this.launch(true);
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
    // 正常終了（無音等）からの短い再開では表示を変えない。Chrome は
    // 連続認識でも定期的に切れるため、毎回「再開中…」に点滅すると
    // 不安定に見える。再開が長引いたときだけ watchdog 側で表示する。
    if (isRestart && this.lastError) {
      this.setStatus(captionStatusForError(this.lastError), this.lastError);
    } else if (!isRestart) {
      this.setStatus("starting", "");
    } else if (this.status !== "listening") {
      this.setStatus("restarting", "");
    }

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
    // onaudiostart を出さない Chrome 系でも、音・発話の開始で固着判定を解く。
    const onSound = () => {
      if (gen !== this.generation || !this.intent) return;
      this.clearTimer(this.watchdogTimer);
      this.watchdogTimer = null;
    };
    rec.onsoundstart = onSound;
    rec.onspeechstart = onSound;
    rec.onresult = (ev) => {
      if (gen !== this.generation || !this.intent) return;
      this.sawResult = true;
      this.failures = 0;
      this.quickEndStreak = 0;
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
      if (code === "language-not-supported") {
        this.giveUp("unsupported", code, gen);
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

    // 無音（no-speech）や中断（aborted）は Chrome の通常動作。失敗として
    // 数えると、静かな配信では字幕が諦めて消えてしまう。短い間隔で再開する。
    // 即死が続く場合だけ間隔を少しずつ空けて空回りを防ぐ（上限2秒）。
    if (code === "no-speech" || code === "aborted") {
      this.lastError = "";
      this.quickEndStreak = ranMs >= 3000 ? 0 : this.quickEndStreak + 1;
      const delay = Math.min(2000, 300 * 2 ** Math.min(3, this.quickEndStreak));
      this.scheduleRestart(delay, this.status === "listening" ? "listening" : "restarting", "");
      return;
    }
    // 十分長く動いた後の終了（無音タイムアウト等）は正常。再開する。
    // 直後の即時再開は Chrome が network/aborted を返しやすいので 300ms 空ける。
    if (this.sawResult || ranMs >= 8000 || (!code && ranMs >= 3000)) {
      this.failures = 0;
      this.quickEndStreak = 0;
      this.lastError = "";
      this.scheduleRestart(300, this.status === "listening" ? "listening" : "restarting", "");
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
      rec.onsoundstart = null;
      rec.onspeechstart = null;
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
    // 一時的エラーでは諦めない。バックオフは上限10秒で、回線・マイクが
    // 戻れば次の再試行で自動復帰する（手動再開を待たない）。
    const delay = Math.min(10000, 400 * 2 ** Math.min(5, this.failures - 1));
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
      rec.onsoundstart = null;
      rec.onspeechstart = null;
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
