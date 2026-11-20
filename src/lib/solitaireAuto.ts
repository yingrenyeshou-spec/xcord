// ソリティア (クロンダイク) の自動配置ロジック (純粋関数・JSX なし)。
// Solitaire.tsx から使う。Node のテストからも直接 import できるよう
// erasable な TypeScript だけを使うこと (enum・parameter property 禁止)。

export type SolSuit = "spade" | "heart" | "diamond" | "club";
export type SolCard = { id: number; suit: SolSuit; rank: number; faceUp: boolean };
export type SolGame = {
  tableau: SolCard[][];
  foundations: SolCard[][];
  stock: SolCard[];
  waste: SolCard[];
};
export type SolDest = { type: "tableau"; col: number } | { type: "foundation"; suit: SolSuit };

export const SOL_SUITS: SolSuit[] = ["spade", "heart", "diamond", "club"];
export const SOL_SUIT_RED: Record<SolSuit, boolean> = {
  spade: false,
  heart: true,
  diamond: true,
  club: false,
};

export function solSuitIndex(s: SolSuit): number {
  return SOL_SUITS.indexOf(s);
}

/** 場の列の上にこのカードを置けるか。top が undefined = 空の列 (K のみ)。 */
export function canTableau(card: SolCard, top: SolCard | undefined): boolean {
  if (!top) return card.rank === 13;
  if (!top.faceUp) return false;
  return SOL_SUIT_RED[card.suit] !== SOL_SUIT_RED[top.suit] && card.rank === top.rank - 1;
}

/** 組札にこのカードを置けるか (同じマークで A→K)。 */
export function canFoundation(card: SolCard, pile: SolCard[]): boolean {
  if (pile.length === 0) return card.rank === 1;
  return card.rank === pile[pile.length - 1].rank + 1;
}

/** 組札へ送っても安全なカードか (反対色の組札が十分進んでいれば安全)。
 * rank が 2 以下は常に安全。それ以上は反対色の 2 つの組札が
 * rank-1 以上進んでいれば、このカードの上に置くはずのカードは
 * もう場に出ている (裏向きで埋もれていない) ので安全。 */
export function isSafeToCollect(card: SolCard, foundations: SolCard[][]): boolean {
  if (!canFoundation(card, foundations[solSuitIndex(card.suit)])) return false;
  if (card.rank <= 2) return true;
  const opposite = SOL_SUITS.filter((s) => SOL_SUIT_RED[s] !== SOL_SUIT_RED[card.suit]);
  return opposite.every((s) => foundations[solSuitIndex(s)].length >= card.rank - 1);
}

/** このカードを置ける場の列を探す。曖昧なときは null (自動では置かない)。
 * - 置ける列がちょうど 1 つ → その列。
 * - 複数ある場合、裏向きカードがめくれる列がちょうど 1 つ → その列。
 * - それ以外 (複数あってどれもめくれない / めくれる列が複数) → null。
 * excludeCol: 自分の列 (場のカードの自動配置で自分の列を除く)。 */
export function findTableauDest(
  card: SolCard,
  game: SolGame,
  excludeCol: number = -1,
): { type: "tableau"; col: number } | null {
  const legal: number[] = [];
  for (let col = 0; col < 7; col++) {
    if (col === excludeCol) continue;
    const target = game.tableau[col];
    if (canTableau(card, target[target.length - 1])) legal.push(col);
  }
  if (legal.length === 0) return null;
  if (legal.length === 1) return { type: "tableau", col: legal[0] };
  // 複数あるときは裏向きカードがめくれる列を優先 (それが 1 つだけなら)。
  const flipping = legal.filter((col) => {
    const target = game.tableau[col];
    const top = target[target.length - 1];
    return !!top && top.faceUp && target.length >= 2 && !target[target.length - 2].faceUp;
  });
  if (flipping.length === 1) return { type: "tableau", col: flipping[0] };
  return null;
}

/** カード 1 枚の自動配置先を探す (組札優先・次に場)。
 * - 組札に安全に送れる (isSafeToCollect) なら組札。
 * - そうでなければ置ける場の列 (findTableauDest のルール)。
 * 見つからなければ null。誤って置くことがないよう、曖昧な場合は置かない。 */
export function findAutoDest(
  card: SolCard,
  game: SolGame,
  excludeCol: number = -1,
): SolDest | null {
  if (isSafeToCollect(card, game.foundations)) {
    return { type: "foundation", suit: card.suit };
  }
  return findTableauDest(card, game, excludeCol);
}

function cloneSolGame(g: SolGame): SolGame {
  return {
    tableau: g.tableau.map((col) => col.map((c) => ({ ...c }))),
    foundations: g.foundations.map((pile) => pile.map((c) => ({ ...c }))),
    stock: g.stock.map((c) => ({ ...c })),
    waste: g.waste.map((c) => ({ ...c })),
  };
}

export type SolAutoMove = { card: SolCard; dest: SolDest };

/** 捨て札の一番上のカードを自動で置けるだけ置く (カスケード)。
 * 入力の game は変更しない。新しい game と、置いたカードの一覧、
 * スコア加算 (組札 +10 / 場 +5) を返す。置けるものがなければ moved は空。 */
export function autoPlaceWaste(game: SolGame): {
  game: SolGame;
  moved: SolAutoMove[];
  scoreDelta: number;
} {
  const next = cloneSolGame(game);
  const moved: SolAutoMove[] = [];
  let scoreDelta = 0;
  // カスケードは最大 52 回 (山札 1 枚につき 1 回までしか置けないため十分)。
  for (let i = 0; i < 52; i++) {
    const top = next.waste[next.waste.length - 1];
    if (!top) break;
    const dest = findAutoDest(top, next);
    if (!dest) break;
    next.waste.pop();
    if (dest.type === "foundation") {
      next.foundations[solSuitIndex(dest.suit)].push(top);
      scoreDelta += 10;
    } else {
      next.tableau[dest.col].push(top);
      scoreDelta += 5;
    }
    moved.push({ card: { ...top }, dest });
  }
  return { game: next, moved, scoreDelta };
}
