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
// BroadcastChannel でタブ間のリーダー選出をする。
// 2026-12-15 連続スイープ 0541 #20: 従来は「最も小さいタブID＝最古タブ」
// 固定で、最古タブが凍結・バックグラウンド・未操作 (AudioContext が
// suspended のまま) だと前景タブまで無音になった。可視性・フォーカス・
// 操作済み・AudioContext 状態でスコア付けし、1秒ごとのハートビートで
// 生存確認する。ハートビートが途絶えた (凍結・クラッシュ) タブの主張は
// 期限切れとして次点が引き継ぐ。ミュート中のタブは主張しない
// (従来はミュートしたリーダーが他タブの着信音まで止めていた)。
// チャンネルはモジュール読み込み時に開く（startRingtone の後から開くと、
// 先に届いた他タブの claim を取りこぼして二重に鳴るため）。
// 非対応ブラウザでは調停なし（従来通りそのタブが鳴らす）。
const RING_CHANNEL_NAME = "xcord:ringtone-leader";
const myTabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
type RingClaim = { score: number; at: number };
// callId -> tabId -> 主張 (スコアと最終ハートビート受信時刻)
const claimsByCall = new Map<string, Map<string, RingClaim>>();
const CLAIM_STALE_MS = 3500;
let ringChannel: BroadcastChannel | null = null;
let heartbeatTimer: number | null = null;
let hasInteracted = false;
const lastClaimResponseAt = new Map<string, number>();

/** このタブの鳴らしやすさ。前景・操作済み・再生可能なタブほど高い。 */
function myRingScore(): number {
  if (typeof document === "undefined") return 0;
  let score = 0;
  if (document.visibilityState === "visible") score += 4;
  try { if (document.hasFocus()) score += 2; } catch {}
  const activated =
    hasInteracted ||
    (typeof navigator !== "undefined" &&
      !!(navigator as Navigator & { userActivation?: { hasBeenActive?: boolean } })
        .userActivation?.hasBeenActive);
  if (activated) score += 2;
  if (audioCtx && audioCtx.state === "running") score += 1;
  return score;
}

function pruneStaleClaims(callId: string): Map<string, RingClaim> {
  let claims = claimsByCall.get(callId);
  if (!claims) {
    claims = new Map();
    claimsByCall.set(callId, claims);
  }
  const now = Date.now();
  for (const [tabId, claim] of Array.from(claims.entries())) {
    if (tabId !== myTabId && now - claim.at > CLAIM_STALE_MS) claims.delete(tabId);
  }
  return claims;
}

/** このタブがその着信のリーダーかどうか (高スコア優先・同点は小さいタブID)。 */
function isLeader(callId: string): boolean {
  const claims = pruneStaleClaims(callId);
  const mine = claims.get(myTabId);
  const myScore = mine ? mine.score : myRingScore();
  for (const [tabId, claim] of claims.entries()) {
    if (tabId === myTabId) continue;
    if (claim.score > myScore) return false;
    if (claim.score === myScore && tabId < myTabId) return false;
  }
  return true;
}

function broadcastClaim(callId: string): void {
  const claims = pruneStaleClaims(callId);
  if (isRingtoneMuted()) {
    // ミュート中は主張せず、既存の主張も取り下げる (他タブに譲る)。
    if (claims.delete(myTabId)) {
      try {
        ringChannel?.postMessage({ type: "release", callId, tabId: myTabId });
      } catch {}
    }
    return;
  }
  const score = myRingScore();
  claims.set(myTabId, { score, at: Date.now() });
  try {
    ringChannel?.postMessage({ type: "claim", callId, tabId: myTabId, score });
  } catch {}
}

/** リーダー判定をやり直し、鳴らす／譲るを現在の状態に合わせる。 */
function reevaluateRinging(): void {
  const callId = ringingCallId;
  if (!callId) return;
  if (isRingtoneMuted() || !isLeader(callId)) {
    if (ringTimer !== null) {
      window.clearInterval(ringTimer);
      ringTimer = null;
    }
    return;
  }
  if (ringTimer === null) startRingTimer();
}

function startHeartbeat(): void {
  if (heartbeatTimer !== null || typeof window === "undefined") return;
  heartbeatTimer = window.setInterval(() => {
    if (!ringingCallId) {
      stopHeartbeat();
      return;
    }
    broadcastClaim(ringingCallId);
    reevaluateRinging();
  }, 1000);
}

function stopHeartbeat(): void {
  if (heartbeatTimer !== null) {
    window.clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

try {
  if (typeof window !== "undefined" && typeof BroadcastChannel !== "undefined") {
    ringChannel = new BroadcastChannel(RING_CHANNEL_NAME);
    ringChannel.onmessage = (ev: MessageEvent) => {
      const d = ev.data as { type?: string; callId?: string; tabId?: string; score?: unknown } | null;
      if (!d || typeof d !== "object") return;
      if (d.type === "claim" && typeof d.callId === "string" && typeof d.tabId === "string") {
        if (d.tabId === myTabId) return;
        const claims = pruneStaleClaims(d.callId);
        claims.set(d.tabId, {
          score: typeof d.score === "number" && Number.isFinite(d.score) ? d.score : 0,
          at: Date.now(),
        });
        if (ringingCallId === d.callId) {
          // 自分の方が優先度が高い場合は主張を送り返して相手に譲らせる
          // (ハートビート待ちの最大1秒の二重鳴動を避ける。連打防止に間引く)。
          const now = Date.now();
          if (isLeader(d.callId) && now - (lastClaimResponseAt.get(d.callId) || 0) >= 900) {
            lastClaimResponseAt.set(d.callId, now);
            broadcastClaim(d.callId);
          }
          reevaluateRinging();
        }
      } else if (d.type === "release" && typeof d.callId === "string" && typeof d.tabId === "string") {
        // リーダーがタブを閉じた／ミュートした：主張を消し、次点なら鳴らす。
        const claims = claimsByCall.get(d.callId);
        claims?.delete(d.tabId);
        if (claims && claims.size === 0 && ringingCallId !== d.callId) claimsByCall.delete(d.callId);
        if (ringingCallId === d.callId) reevaluateRinging();
      } else if (d.type === "stop" && typeof d.callId === "string") {
        // 他タブで着信が終わった：このタブでも止める（再送はしない）。
        // 2026-12-13 1341 #29e: 話し中／DND でこのタブが鳴らしていなくても
        // 主張記録は消す。従来は ringingCallId 一致時しか消えず、鳴らさ
        // なかったタブに着信ごとの記録が溜まり続けた。
        if (ringingCallId === d.callId) stopRingtoneLocal();
        else claimsByCall.delete(d.callId);
        lastClaimResponseAt.delete(d.callId);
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
    // 前景化・フォーカス・初回操作でスコアが変わったら主張し直す (#20)。
    const onScoreMaybeChanged = () => {
      if (!ringingCallId) return;
      broadcastClaim(ringingCallId);
      reevaluateRinging();
    };
    document.addEventListener("visibilitychange", onScoreMaybeChanged);
    window.addEventListener("focus", onScoreMaybeChanged);
    window.addEventListener("blur", onScoreMaybeChanged);
    const onFirstGesture = () => {
      hasInteracted = true;
      onScoreMaybeChanged();
    };
    window.addEventListener("pointerdown", onFirstGesture);
    window.addEventListener("keydown", onFirstGesture);
  }
} catch {
  ringChannel = null;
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
    // 0541 #20: 主張も取り下げ、ミュートしていない他タブに譲る。
    if (ringingCallId) broadcastClaim(ringingCallId);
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
  // AudioContext が running になった分スコアが上がるため主張し直す (#20)。
  if (ringingCallId) broadcastClaim(ringingCallId);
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
  stopHeartbeat();
  if (ringingCallId) {
    claimsByCall.delete(ringingCallId);
    lastClaimResponseAt.delete(ringingCallId);
  }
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
  // #10/#20: リーダー選出。スコア付きで主張し、ハートビートで
  // 生存・優先度を伝え続ける。リーダーでなければ鳴らさず待機し、
  // リーダーのハートビートが途絶えたら引き継ぐ。
  broadcastClaim(callId);
  startHeartbeat();
  reevaluateRinging();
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
