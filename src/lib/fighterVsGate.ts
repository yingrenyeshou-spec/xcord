// VS画面の読み込み待ちゲート (Team B・2026-11-27)。
// React に依存しない純粋ロジックのため、node プローブでタイマーと合図を
// モックして検証できる。FighterOnline.tsx がこれを配線する。
//
// 進む条件 (すべて満たしたら onEnter を1回だけ呼ぶ):
//   (a) 自分のフレーム読み込み完了 && (サーバー側ゲートが無い || 相手の
//       準備完了が届いた) — コード対戦ではサーバーの fighter:ready-wait /
//       fighter:ready-done が相手側のゲートになる (15秒でサーバーが解除)。
//       クイックプレイにはサーバー側ゲートが無いため、自分の読み込み完了で進む。
//       ただし Team 2 (2026-11-27・NEW24) から waitOppLoad が真のときは、
//       さらに相手キャラの読み込み完了 (markOppLoaded) も要る。クイック
//       プレイで使う。相手キャラが fighter:start 時点で不明な場合は、最初の
//       スナップショットで判明してからそのキャラの読み込みが終わるまで待つ。
//       相手マシン側の読み込み完了そのものは、クイックプレイではサーバーが
//       fighter:ready を中継しないためクライアントからは観測できない
//       (server.js は編集禁止のため本ラウンドでは直せない)。ここで待つのは
//       「相手キャラのコマがこの端末で読み込み済み」である。
//   (b) 上限時間 (timeoutMs) の経過 — 通信が切れた・相手が応答しない・
//       サーバーが ready-done を送らない場合でも、VS画面に閉じ込めない。
//       タイムアウトで進んだ場合、フレームはバックグラウンドで読み続ける
//       (FighterOnline の既存 preload がスナップショット毎に呼ぶため)。
//   (c) VS画面の最低表示時間 (minMs・既定 2500ms) の経過 — 両方の準備が
//       早くそろっても VS画面が一瞬で消えないようにする (Team A の
//       VS_MIN_MS と同じ)。読み込み自体が長ければ完了直後に進む。
// 自分の読み込み完了時 (markLoaded) には onReadyToSend を呼ぶ。呼び出し側は
// ここで fighter:ready を送る (サーバーへの「フレーム読み込み完了」の合図。
// 新規イベントは作らない。既存の fighter:ready チャネルに載せる)。

export type FighterVsGateOptions = {
  /** サーバー側の ready-wait ゲートがあるか (コード対戦 true / クイックプレイ false)。 */
  serverGate: boolean;
  /** 相手キャラの読み込み完了も進む条件にするか (Team 2・NEW24。クイック
   *  プレイ true / コード対戦 false)。真のときは markOppLoaded() が呼ばれる
   *  まで進まない (タイムアウト時は (b) で進む)。コード対戦はサーバー側の
   *  ready-done が相手側の準備を保証するため付けない。 */
  waitOppLoad?: boolean;
  /** 上限時間 (ms)。コード対戦 20000 / クイックプレイ 8000 を想定。 */
  timeoutMs: number;
  /** VS画面の最低表示時間 (ms)。Team A の VS_MIN_MS=2500 と同じ約2〜3秒。
   *  両方の準備が早くそろっても、VS画面が一瞬で消えないようにする。
   *  読み込み自体がこれより長ければ、完了直後に進む (余計に待たせない)。 */
  minMs?: number;
  /** 試合画面へ進むときに1回だけ呼ばれる。 */
  onEnter: () => void;
  /** 自分の読み込み完了時に呼ばれる (fighter:ready 送信は呼び出し側で行う)。 */
  onReadyToSend?: () => void;
  /** テスト用のタイマー注入 (既定は globalThis.setTimeout / clearTimeout)。 */
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (id: unknown) => void;
  /** テスト用の時計注入 (既定は Date.now)。 */
  nowFn?: () => number;
};

export class FighterVsGate {
  private readonly opts: FighterVsGateOptions;
  private myLoaded = false;
  private oppLoaded = false;
  private released = false;
  private timedOut = false;
  private enteredFlag = false;
  private started = false;
  private readySent = false;
  private startedAt = 0;
  private timerId: unknown = null;
  private minTimerId: unknown = null;

  constructor(opts: FighterVsGateOptions) {
    this.opts = opts;
  }

  private now(): number {
    return this.opts.nowFn ? this.opts.nowFn() : Date.now();
  }

  private setTimeout(fn: () => void, ms: number): unknown {
    const setTimeoutFn =
      this.opts.setTimeoutFn ?? ((f: () => void, m: number) => setTimeout(f, m));
    return setTimeoutFn(fn, ms);
  }

  private clearTimeout(id: unknown): void {
    const clearTimeoutFn =
      this.opts.clearTimeoutFn ?? ((i: unknown) => clearTimeout(i as never));
    clearTimeoutFn(id);
  }

  /** ゲート開始 (上限タイマーを動かす)。cancel 後の再開では状態を初期化する。 */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.myLoaded = false;
    this.oppLoaded = false;
    this.released = false;
    this.timedOut = false;
    this.enteredFlag = false;
    this.readySent = false;
    this.startedAt = this.now();
    this.timerId = this.setTimeout(() => {
      this.timedOut = true;
      this.tryEnter();
    }, this.opts.timeoutMs);
  }

  /** 追加キャラが見つかる等で「まだ読み込み中」に戻す。相手キャラが後から
   *  判明した場合もここを通るため、相手側の完了も一緒にリセットする。 */
  markLoading(): void {
    this.myLoaded = false;
    this.oppLoaded = false;
    this.readySent = false;
  }

  /** 自分のフレーム読み込み完了。fighter:ready 送信の合図を出す。 */
  markLoaded(): void {
    if (this.enteredFlag) return;
    this.myLoaded = true;
    // fighter:ready の合図は最初の1回だけ (読み込み完了通知が複数経路から
    // 来てもサーバーへ重ねて送らない)。
    if (!this.readySent) {
      this.readySent = true;
      this.opts.onReadyToSend?.();
    }
    this.tryEnter();
  }

  /** 相手の準備完了 (fighter:ready-done 受信)。 */
  markReleased(): void {
    if (this.enteredFlag) return;
    this.released = true;
    this.tryEnter();
  }

  /** 相手キャラの読み込み完了 (Team 2・NEW24。クイックプレイで使う)。
   *  相手キャラが判明し、そのコマがこの端末で読み込み済みのときに呼ぶ。
   *  waitOppLoad が偽のときは呼んでも何も変わらない。 */
  markOppLoaded(): void {
    if (this.enteredFlag) return;
    this.oppLoaded = true;
    this.tryEnter();
  }

  /** 相手キャラがまだ読み込み中の状態に戻す (markLoading と同じ扱い)。 */
  markOppLoading(): void {
    this.oppLoaded = false;
  }

  /** ゲート破棄 (ロビー復帰・試合終了時)。タイマーを止める。 */
  cancel(): void {
    if (this.timerId != null) {
      this.clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (this.minTimerId != null) {
      this.clearTimeout(this.minTimerId);
      this.minTimerId = null;
    }
    this.started = false;
  }

  get entered(): boolean {
    return this.enteredFlag;
  }

  get state(): { myLoaded: boolean; oppLoaded: boolean; released: boolean; timedOut: boolean; entered: boolean } {
    return {
      myLoaded: this.myLoaded,
      oppLoaded: this.oppLoaded,
      released: this.released,
      timedOut: this.timedOut,
      entered: this.enteredFlag,
    };
  }

  private tryEnter(): void {
    if (this.enteredFlag) return;
    const bothReady =
      this.myLoaded &&
      (!this.opts.serverGate || this.released) &&
      (!this.opts.waitOppLoad || this.oppLoaded);
    if (!bothReady && !this.timedOut) return;
    // VS画面の最低表示時間 (minMs) が経つまでは進まない。条件が早くそろった
    // 場合は残り時間を待つタイマーを1本だけ立てる (二重に立てない)。
    // タイムアウト (8000/20000ms) は minMs より長いため、タイムアウトで進む
    // ときはここに引っかからない。
    const minMs = this.opts.minMs ?? 2500;
    const remain = minMs - (this.now() - this.startedAt);
    if (remain > 0) {
      if (this.minTimerId == null) {
        this.minTimerId = this.setTimeout(() => {
          this.minTimerId = null;
          this.tryEnter();
        }, remain);
      }
      return;
    }
    this.enteredFlag = true;
    this.cancel();
    this.opts.onEnter();
  }
}
