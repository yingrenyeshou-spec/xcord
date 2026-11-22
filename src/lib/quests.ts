// デイリークエスト（DiscordのI提案「クエスト／デイリーミッション」）。
// 「今日のクエスト3つ」を出し、達成でストリークが伸びる。毎日開く理由を作る。
// DBにテーブルを作る方式（提案書の想定）が本筋だが、今回はマイグレーションなしの
// ため進捗はこの端末だけ（localStorage）に保存する。サーバー永続化はフォローアップ
// （ゲーム進行状況のアカウント同期と一緒に決めるのが筋）。
// 報酬は今のところ達成表示＋ストリークのみ。バッジ付与はサーバー側のため今回はなし。

export type QuestType = "post" | "react" | "like" | "message" | "dm" | "voice";

export type QuestDef = {
  id: QuestType;
  label: string;
  target: number;
  unit?: string;
};

export const QUEST_POOL: QuestDef[] = [
  { id: "post", label: "投稿を1件する", target: 1, unit: "件" },
  { id: "react", label: "リアクションを5回する", target: 5, unit: "回" },
  { id: "like", label: "いいねを3回する", target: 3, unit: "回" },
  { id: "message", label: "チャンネルでメッセージを5回送る", target: 5, unit: "回" },
  { id: "dm", label: "DMを1件送る", target: 1, unit: "件" },
  { id: "voice", label: "ボイスチャンネルに10分参加する", target: 10, unit: "分" },
];

export type QuestState = QuestDef & { progress: number; done: boolean };

const STORE_KEY = "xcord:quests-v1";
const VOICE_JOIN_KEY = "xcord:quest-voice-join";

type QuestStore = {
  date: string;
  progress: Partial<Record<QuestType, number>>;
  done: QuestType[];
  streak: number;
  lastAllDoneDate: string | null;
};

function todayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function yesterdayKey(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return todayKey(d);
}

// 日付シードの決定的なシャッフルで、今日の3つを選ぶ（全員同じ3つ）。
function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function getTodayQuestDefs(date = new Date()): QuestDef[] {
  let seed = hashSeed(todayKey(date));
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pool = [...QUEST_POOL];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, 3);
}

function loadStore(): QuestStore {
  const empty: QuestStore = { date: todayKey(), progress: {}, done: [], streak: 0, lastAllDoneDate: null };
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as QuestStore;
    if (parsed.date !== todayKey()) {
      // 日付が変わったら進捗をリセット（ストリークは保持）。
      return { ...empty, streak: parsed.streak ?? 0, lastAllDoneDate: parsed.lastAllDoneDate ?? null };
    }
    return { ...empty, ...parsed };
  } catch {
    return empty;
  }
}

function saveStore(store: QuestStore): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {}
}

function notifyUpdated(): void {
  try {
    window.dispatchEvent(new CustomEvent("app:quest-updated"));
  } catch {}
}

export function getTodayQuests(): { quests: QuestState[]; streak: number; allDone: boolean } {
  if (typeof window === "undefined") {
    return { quests: getTodayQuestDefs().map((q) => ({ ...q, progress: 0, done: false })), streak: 0, allDone: false };
  }
  const store = loadStore();
  const quests = getTodayQuestDefs().map((q) => {
    const progress = Math.min(q.target, store.progress[q.id] ?? 0);
    return { ...q, progress, done: progress >= q.target };
  });
  return { quests, streak: store.streak, allDone: quests.length > 0 && quests.every((q) => q.done) };
}

// イベントを記録する。クエスト達成時は success 音の合図を QuestCard 側が出す。
export function recordQuestEvent(type: QuestType, n = 1): void {
  if (typeof window === "undefined" || n <= 0) return;
  const store = loadStore();
  const before = getTodayQuests();
  const wasAllDone = before.allDone;
  store.progress[type] = (store.progress[type] ?? 0) + n;
  const def = QUEST_POOL.find((q) => q.id === type);
  if (def && (store.progress[type] ?? 0) >= def.target && !store.done.includes(type)) {
    store.done.push(type);
  }
  // 3つ全部そろったらストリークを更新する。
  const after = getTodayQuestDefs().map((q) => (store.progress[q.id] ?? 0) >= q.target);
  if (after.every(Boolean) && !wasAllDone) {
    store.streak = store.lastAllDoneDate === yesterdayKey() ? store.streak + 1 : 1;
    store.lastAllDoneDate = todayKey();
  }
  saveStore(store);
  notifyUpdated();
}

// ボイス参加時間の記録。参加時に呼んで退出時に分数を加算する。
export function noteVoiceJoin(): void {
  try {
    localStorage.setItem(VOICE_JOIN_KEY, String(Date.now()));
  } catch {}
}

export function noteVoiceLeave(): void {
  try {
    const raw = localStorage.getItem(VOICE_JOIN_KEY);
    if (!raw) return;
    localStorage.removeItem(VOICE_JOIN_KEY);
    const minutes = Math.floor((Date.now() - Number(raw)) / 60000);
    if (minutes > 0) recordQuestEvent("voice", minutes);
  } catch {}
}
