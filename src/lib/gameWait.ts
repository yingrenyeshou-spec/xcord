// 伝言ゲームのロビー待機 (最小化) 状態。
// GamePanel の親 (チャンネルページ) は画面遷移でアンマウントされるため、
// 待機状態はここ (モジュールレベル) に置き、表示は (main) レイアウトに
// 置く GameWaitFloat が担う。ソケットはシングルトンのため、パネルを閉じても
// game ルームへの参加は残り、game:state が届き続ける (game:leave は送らない)。
// 始まったら自動でゲーム画面へ戻る (started 通知 → フロートが遷移する)。
import { getSocket } from "@/lib/socket";

export type GameWaitInfo = {
  gameId: string;
  channelId: string;
  serverId: string;
  /** 自分の ID。キック/離脱済みかを state の players で見るため。 */
  meId?: string;
  /** 待機の保存時刻 (ms epoch)。復元時の TTL 判定に使う。 */
  savedAt?: number;
};

type Listener = () => void;
type StartedListener = (info: GameWaitInfo) => void;

let wait: GameWaitInfo | null = null;
const listeners = new Set<Listener>();
const startedListeners = new Set<StartedListener>();
let socketWired = false;
let restored = false;

const WAIT_KEY = "xcord:game-wait";

/** 待機エントリの有効期限。30 分を超えた復元は破棄する (#33)。 */
export const GAME_WAIT_TTL_MS = 30 * 60 * 1000;

export function getGameWait(): GameWaitInfo | null {
  return wait;
}

export function subscribeGameWait(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function onGameWaitStarted(fn: StartedListener): () => void {
  startedListeners.add(fn);
  return () => {
    startedListeners.delete(fn);
  };
}

function emit() {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      /* 通知先の失敗は待機に影響させない */
    }
  });
}

function emitStarted(info: GameWaitInfo) {
  startedListeners.forEach((fn) => {
    try {
      fn(info);
    } catch {
      /* 通知先の失敗は待機に影響させない */
    }
  });
}

function persist() {
  try {
    if (wait) localStorage.setItem(WAIT_KEY, JSON.stringify(wait));
    else localStorage.removeItem(WAIT_KEY);
  } catch {
    /* プライベートモード等では保存できないが待機自体は続ける */
  }
}

function handleState(state: any) {
  if (!wait || !state || state.id !== wait.gameId) return;
  // ロビー中にキック/離脱した場合も待機を解除する (以前は lobby で
  // 早期 return していたためフロートが残り続けていた)。
  if (wait.meId) {
    const me = (state.players || []).find((p: any) => p.userId === wait.meId);
    if (me?.leftAt) {
      stopGameWait();
      return;
    }
  }
  if (state.status === "lobby") return;
  const info = wait;
  // 終わった (finished/cancelled) 場合は待機だけ解除し、画面は戻さない。
  if (state.status === "finished" || state.status === "cancelled") {
    stopGameWait();
    return;
  }
  // キック/離脱済みなら始まっても戻らない (観戦にもならない)。
  if (info.meId) {
    const me = (state.players || []).find((p: any) => p.userId === info.meId);
    if (me?.leftAt) {
      stopGameWait();
      return;
    }
  }
  // 始まった (prompt/drawing/guessing/reveal)。待機を止めて自動復帰する。
  stopGameWait();
  emitStarted(info);
}

function handleStarting(payload: any) {
  if (!wait || payload?.gameId !== wait.gameId) return;
  // game:starting の直後に game:state (prompt) が来るが、取りこぼしに
  // 備えて再同期して最新状態を取る。
  try {
    getSocket().emit("game:sync", { gameId: wait.gameId });
  } catch {
    /* 送信失敗は game:state の到着で補う */
  }
}

function handleConnect() {
  if (!wait) return;
  // 再接続でルームから外れるため、game:sync で入り直す (参加者なら
  // サーバーが game ルームへ再参加させ、最新 state を送ってくれる)。
  try {
    getSocket().emit("game:sync", { gameId: wait.gameId });
  } catch {
    /* 送信失敗は次回の state 待ちになる */
  }
}

function handleKicked(payload: any) {
  if (wait && payload?.gameId === wait.gameId) stopGameWait();
}

function ensureSocketWired() {
  if (socketWired) return;
  socketWired = true;
  try {
    const socket = getSocket();
    socket.on("game:state", handleState);
    socket.on("game:kicked", handleKicked);
    socket.on("game:starting", handleStarting);
    socket.on("connect", handleConnect);
  } catch {
    /* ソケットが無い環境では待機の監視だけできない */
  }
}

export function startGameWait(info: GameWaitInfo) {
  wait = { ...info, savedAt: Date.now() };
  persist();
  ensureSocketWired();
  // 開始直後の最小化などで state を取りこぼさないよう、最新状態を取る。
  try {
    getSocket().emit("game:sync", { gameId: info.gameId });
  } catch {
    /* 送信失敗は game:state の到着で補う */
  }
  emit();
}

export function stopGameWait() {
  if (!wait) return;
  wait = null;
  persist();
  emit();
}

/** パネルが開いたときに、開いたゲームの待機だけ止める。 */
export function stopGameWaitIf(gameId: string) {
  if (wait?.gameId === gameId) stopGameWait();
}

function removeStored() {
  try {
    localStorage.removeItem(WAIT_KEY);
  } catch {
    /* 削除の失敗は復元の可否に影響させない */
  }
}

// 復元時の REST 検証 (#33)。GET /api/games/[id] で存在と状態を確認する。
// - "ok": ゲームがあり、待機を続けられる (lobby / 進行中)。
// - "gone": 存在しない / 終了・キャンセル済み / 自分が離脱済み → 破棄する。
// - "unknown": ネットワークエラー・5xx・応答の解析失敗 → 判定できない。
//   検証できないだけでゲームが終わった証拠はないためエントリを残す。
//   残しても TTL (30 分) が上限になり、ソケット再接続時の game:sync でも
//   終了済みなら handleState が待機を解除する。
async function verifyGameWait(info: GameWaitInfo): Promise<"ok" | "gone" | "unknown"> {
  let res: Response;
  try {
    res = await fetch(`/api/games/${encodeURIComponent(info.gameId)}`);
  } catch {
    return "unknown";
  }
  if (!res.ok) {
    if (res.status === 404 || res.status === 401 || res.status === 403) return "gone";
    return "unknown";
  }
  let data: any;
  try {
    data = await res.json();
  } catch {
    return "unknown";
  }
  const game = data?.game;
  if (!game || typeof game !== "object") return "gone";
  if (game.status === "finished" || game.status === "cancelled") return "gone";
  if (info.meId && Array.isArray(game.players)) {
    const me = game.players.find((p: any) => p.userId === info.meId);
    if (me?.leftAt) return "gone";
  }
  return "ok";
}

// リロード後の復帰用。レイアウトのフロートがマウント時に一度だけ呼ぶ。
// TTL (30 分) と GET /api/games/[id] で検証してから復元する (#33)。
// 検証が終わるまで待機は表示しない (古いエントリが一瞬出るのを防ぐ)。
// 復帰したら game:sync で最新状態を確認し、始まっていれば自動復帰、
// 終わっていれば待機を解除する。
export async function restoreGameWait(): Promise<GameWaitInfo | null> {
  if (restored) return wait;
  restored = true;
  try {
    const raw = localStorage.getItem(WAIT_KEY);
    if (!raw) return null;
    const info = JSON.parse(raw) as GameWaitInfo;
    if (!info?.gameId || !info?.channelId || !info?.serverId) {
      removeStored();
      return null;
    }
    // TTL: 保存時刻が無い (旧形式)・不正・30 分超は破棄する。
    if (
      typeof info.savedAt !== "number" ||
      !Number.isFinite(info.savedAt) ||
      Date.now() - info.savedAt > GAME_WAIT_TTL_MS
    ) {
      removeStored();
      return null;
    }
    const verdict = await verifyGameWait(info);
    if (verdict === "gone") {
      removeStored();
      return null;
    }
    wait = info;
    ensureSocketWired();
    try {
      getSocket().emit("game:sync", { gameId: info.gameId });
    } catch {
      /* 送信失敗は game:state の到着で補う */
    }
    emit();
    return wait;
  } catch {
    return null;
  }
}
