// 通話の呼び出し音（WebAudio の短いツートーンを繰り返す）。
// FighterOnline の通知ビープと同じ方式（ユーザー操作済みのページでは
// AudioContext が running になる。suspended なら resume を試み、
// 次のポインタ操作・キー操作でも resume する）。
// ミュート設定はサイト内に存在しないため、バナー上のボタンで切り替える
// ローカル設定（localStorage）にした。着信音だけのミュートで、他の音には影響しない。

const MUTE_KEY = "xcord:call-ringtone-muted";

let audioCtx: AudioContext | null = null;
let ringTimer: number | null = null;
let ringingCallId: string | null = null;

// 2026-12-07 blitz I班 #10: 複数タブで着信音が二重に鳴る問題の調停。
// BroadcastChannel でタブ間のリーダー選出をする：着信ごとに各タブが
// 自分のタブIDを claim し、最も小さいタブIDのタブだけが鳴らす。
// チャンネルはモジュール読み込み時に開く（startRingtone の後から開くと、
// 先に届いた他タブの claim を取りこぼして二重に鳴るため）。
// 非対応ブラウザでは調停なし（従来通りそのタブが鳴らす）。
const RING_CHANNEL_NAME = "xcord:ringtone-leader";
const myTabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
// callId -> その着信を鳴らすと主張したタブIDの集合
const claimsByCall = new Map<string, Set<string>>();
let ringChannel: BroadcastChannel | null = null;
try {
  if (typeof window !== "undefined" && typeof BroadcastChannel !== "undefined") {
    ringChannel = new BroadcastChannel(RING_CHANNEL_NAME);
    ringChannel.onmessage = (ev: MessageEvent) => {
      const d = ev.data as { type?: string; callId?: string; tabId?: string } | null;
      if (!d || typeof d !== "object") return;
      if (d.type === "claim" && typeof d.callId === "string" && typeof d.tabId === "string") {
        let set = claimsByCall.get(d.callId);
        if (!set) {
          set = new Set();
          claimsByCall.set(d.callId, set);
        }
        set.add(d.tabId);
        // 自分より小さいタブIDが主張してきたら、自分が鳴らしていたら譲る。
        if (d.tabId < myTabId && ringingCallId === d.callId && ringTimer !== null) {
          window.clearInterval(ringTimer);
          ringTimer = null;
        } else if (d.tabId > myTabId && ringingCallId === d.callId) {
          // 後から来た大きいタブへ自分の主張を送り直す（取りこぼし対策）。
          try {
            ringChannel?.postMessage({ type: "claim", callId: d.callId, tabId: myTabId });
          } catch {}
        }
      } else if (d.type === "release" && typeof d.callId === "string" && typeof d.tabId === "string") {
        // リーダーがタブを閉じた：主張を消し、自分が次点なら鳴らし始める。
        const claims = claimsByCall.get(d.callId);
        claims?.delete(d.tabId);
        // 2026-12-13 1341 #29e: 空になった主張記録は残さない。
        if (claims && claims.size === 0) claimsByCall.delete(d.callId);
        if (ringingCallId === d.callId && ringTimer === null && !isRingtoneMuted() && isLeader(d.callId)) {
          startRingTimer();
        }
      } else if (d.type === "stop" && typeof d.callId === "string") {
        // 他タブで着信が終わった：このタブでも止める（再送はしない）。
        // 2026-12-13 1341 #29e: 話し中／DND でこのタブが鳴らしていなくても
        // 主張記録は消す。従来は ringingCallId 一致時しか消えず、鳴らさ
        // なかったタブに着信ごとの記録が溜まり続けた。
        if (ringingCallId === d.callId) stopRingtoneLocal();
        else claimsByCall.delete(d.callId);
      } else if (d.type === "mute" && typeof (d as { muted?: unknown }).muted === "boolean") {
        // 2026-12-13 連続スイープ 0541 #30: 他タブで着信音ミュートが
        // 切り替わったらこのタブにも反映する（再送はしない）。
        applyRingtoneMuted((d as { muted: boolean }).muted);
      }
    };
    // リーダーのタブが閉じるとき、他タブへ譲る（close だけでは他タブは気づけない）。
    window.addEventListener("pagehide", () => {
      if (ringingCallId) {
        try {
          ringChannel?.postMessage({ type: "release", callId: ringingCallId, tabId: myTabId });
        } catch {}
      }
    });
  }
} catch {
  ringChannel = null;
}

/** このタブがその着信のリーダー（最も小さいタブID）かどうか。 */
function isLeader(callId: string): boolean {
  const set = claimsByCall.get(callId);
  if (!set || set.size === 0) return true;
  for (const id of set) {
    if (id < myTabId) return false;
  }
  return true;
}

function broadcastClaim(callId: string): void {
  let set = claimsByCall.get(callId);
  if (!set) {
    set = new Set();
    claimsByCall.set(callId, set);
  }
  set.add(myTabId);
  try {
    ringChannel?.postMessage({ type: "claim", callId, tabId: myTabId });
  } catch {}
}

export function isRingtoneMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

/** ミュート状態をこのタブの再生に反映する（他タブへの再送はしない）。 */
function applyRingtoneMuted(muted: boolean): void {
  if (muted) {
    // 2026-12-07 blitz #3: 音だけ止め、着信中の callId は残す。
    // stopRingtone() は ringingCallId も消すため、解除時の再開ができない。
    if (ringTimer !== null) {
      window.clearInterval(ringTimer);
      ringTimer = null;
    }
    return;
  }
  // 2026-12-07 blitz #3: ミュート解除時に着信中なら、その着信の着信音を鳴らし直す。
  // 従来は localStorage を変えるだけで、ミュート中に来た着信は無音のままだった。
  // #10: リーダーでなければ鳴らさない（force で再評価する）。
  if (ringingCallId) startRingtone(ringingCallId, { force: true });
}

export function setRingtoneMuted(muted: boolean): void {
  try {
    localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
  } catch {}
  applyRingtoneMuted(muted);
  // 2026-12-13 連続スイープ 0541 #30: ミュート切替を他タブへも伝える。
  // 従来は localStorage を書くだけで、鳴らしているリーダータブ以外で
  // ミュートしても音は止まらなかった（storage イベントも購読していなかった）。
  try {
    ringChannel?.postMessage({ type: "mute", muted });
  } catch {}
}

// 2026-12-13 連続スイープ 0541 #30: BroadcastChannel が使えない環境向けに
// storage イベントでも他タブのミュート切替を拾う（同一タブでは発火しない）。
try {
  if (typeof window !== "undefined") {
    window.addEventListener("storage", (e) => {
      if (e.key === MUTE_KEY) applyRingtoneMuted(e.newValue === "1");
    });
  }
} catch {}

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    audioCtx ??= new (window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    return audioCtx;
  } catch {
    return null;
  }
}

// resume の再試行（着信イベントはユーザー操作ではないため、
// AudioContext が suspended のままになる場合に備える）
function armResumeOnGesture() {
  const resume = () => {
    if (audioCtx && audioCtx.state === "suspended") void audioCtx.resume();
  };
  window.addEventListener("pointerdown", resume, { once: true });
  window.addEventListener("keydown", resume, { once: true });
}

function beep(ctx: AudioContext, freq: number, t0: number, durSec: number, vol = 0.12) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, t0);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.02);
  gain.gain.setValueAtTime(vol, t0 + durSec - 0.03);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + durSec);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + durSec + 0.05);
}

// 1サイクル 2.4s: 「プルルッ（880Hz×2 → 1175Hz×2）」→ 1.2s 休み、の繰り返し
function playCycle(ctx: AudioContext) {
  const t0 = ctx.currentTime + 0.05;
  beep(ctx, 880, t0, 0.22);
  beep(ctx, 880, t0 + 0.32, 0.22);
  beep(ctx, 1174.66, t0 + 0.64, 0.22);
  beep(ctx, 1174.66, t0 + 0.96, 0.3);
}

/** タイマーを回して実際に鳴らし始める（リーダー判定・ミュート判定済みの前提）。 */
function startRingTimer(): void {
  const ctx = getCtx();
  if (!ctx || !ringingCallId) return;
  if (ringTimer !== null) return;
  armResumeOnGesture();
  playCycle(ctx);
  ringTimer = window.setInterval(() => {
    const c = audioCtx;
    if (!c) return;
    if (c.state === "suspended") void c.resume();
    playCycle(c);
  }, 2400);
}

/** 他タブへの再送なしでこのタブの着信音だけ止める（stop メッセージ受信時用）。 */
function stopRingtoneLocal(): void {
  if (ringTimer !== null) {
    window.clearInterval(ringTimer);
    ringTimer = null;
  }
  if (ringingCallId) claimsByCall.delete(ringingCallId);
  ringingCallId = null;
}

export function startRingtone(callId: string, opts?: { force?: boolean }): void {
  // 同じ着信の再送（発信側の5秒おき再 invite・dm:call-log フォールバック）は
  // 何もしない。ミュート解除からの force だけ再評価する。
  if (ringingCallId === callId && !opts?.force) return;
  // 別タブ・別着信への切替時は前の着信を止める（他タブへも stop を送る）。
  if (ringingCallId && ringingCallId !== callId) stopRingtone();
  // 2026-12-07 blitz #3: ミュート中でも着信中であることを記録する。
  // 従来は早期 return で ringingCallId が立たず、バナーでミュート解除しても
  // その着信は無音のままだった。記録だけ残し、音は鳴らさない。
  ringingCallId = callId;
  // #10: リーダー選出。自分の主張を送り、他タブより小さいタブIDが
  // 既に主張していればこのタブは鳴らさない（主張は記録に残す）。
  broadcastClaim(callId);
  if (isRingtoneMuted()) return;
  if (!isLeader(callId)) return;
  startRingTimer();
}

export function stopRingtone(): void {
  // 他タブへも止める。受信側は再送しないため、往復のループにはならない。
  // 2026-12-13 連続スイープ 0541 #30: 実際に鳴らしていた（リーダーの）
  // タブからしか送っていなかったため、非リーダータブで応答・拒否しても
  // リーダータブが鳴り続けた。着信中と記録しているタブなら誰からでも送る。
  const callId = ringingCallId;
  stopRingtoneLocal();
  if (callId) {
    try {
      ringChannel?.postMessage({ type: "stop", callId });
    } catch {}
  }
}
