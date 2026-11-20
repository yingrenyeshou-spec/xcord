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
};

type Listener = () => void;
type StartedListener = (info: GameWaitInfo) => void;

let wait: GameWaitInfo | null = null;
const listeners = new Set<Listener>();
const startedListeners = new Set<StartedListener>();
let socketWired = false;
let restored = false;

const WAIT_KEY = "xcord:game-wait";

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

function ensureSocketWired() {
  if (socketWired) return;
  socketWired = true;
  try {
    const socket = getSocket();
    socket.on("game:state", handleState);
    socket.on("game:starting", handleStarting);
    socket.on("connect", handleConnect);
  } catch {
    /* ソケットが無い環境では待機の監視だけできない */
  }
}

export function startGameWait(info: GameWaitInfo) {
  wait = info;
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

// リロード後の復帰用。レイアウトのフロートがマウント時に一度だけ呼ぶ。
// 復帰したら game:sync で最新状態を確認し、始まっていれば自動復帰、
// 終わっていれば待機を解除する。
export function restoreGameWait(): GameWaitInfo | null {
  if (restored) return wait;
  restored = true;
  try {
    const raw = localStorage.getItem(WAIT_KEY);
    if (!raw) return null;
    const info = JSON.parse(raw) as GameWaitInfo;
    if (!info?.gameId || !info?.channelId || !info?.serverId) return null;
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
