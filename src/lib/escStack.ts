// Esc キーの優先順位スタック（Discord D3）。
// Discord の Esc は「モーダル → ピッカー → 検索 → 既読化」の多段階で閉じる。
// xcord は従来、各モーダル・ピッカーが独自の Escape リスナーを持つだけだったため、
// 複数開いているときの閉じる順序が定まらなかった。ここでは1つの登録簿に集約し、
// GlobalShortcuts が capture フェーズで最優先のものから順に閉じる。
// D4（モーダル班）も同じ registerEsc に載せることで、後から順序へ参加できる。
export type EscEntry = {
  id: string;
  /** 大きいほど先に閉じる。目安: モーダル 100、ピッカー 60、検索 50、既読化フォールバック 0 */
  priority: number;
  /** true = この Esc を処理した（それ以上は閉じない） */
  close: () => boolean;
};

const entries: EscEntry[] = [];

export function registerEsc(entry: EscEntry): () => void {
  const i = entries.findIndex((e) => e.id === entry.id);
  if (i >= 0) entries[i] = entry;
  else entries.push(entry);
  return () => {
    const j = entries.findIndex((e) => e.id === entry.id);
    if (j >= 0) entries.splice(j, 1);
  };
}

/** 優先度の高いものから順に close を試す。誰かが処理したら true。 */
export function handleEscKey(): boolean {
  const sorted = [...entries].sort((a, b) => b.priority - a.priority);
  for (const e of sorted) {
    try {
      if (e.close()) return true;
    } catch {
      // 1つの closer の失敗で他を止めない
    }
  }
  return false;
}

export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || !!el.isContentEditable;
}
