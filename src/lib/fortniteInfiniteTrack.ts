// Infinite Progression Track（2026-12-17 E-43、v44.10）。
// 本家：Infinite として連勝（Run 継続）で進む報酬トラック
// （Season > Infinite Royale）。報酬は Infinite Starbloom の
// アウトフィット／ツルハシ／バックブリングと Infinite Glitter エモート
// （v44.10 ノート転載で確認。Epic 公式原文・解放に必要な連勝数は未確認）。
//
// xcord には Run の仕組み自体が無いため、ここでは試合結果から連勝
// （現在・自己ベスト）を記録し、トラック報酬の定義を持つ。
// requiredWins が null の間は付与しない（推測で条件を埋めない）。
// 公式条件が確定したら requiredWins を入れるだけで付与が有効になる。

import {
  unlockBackBling,
  unlockPickaxe,
  unlockSkin,
} from "./fortniteCosmetics";
import { unlockEmote } from "./fortniteEmotes";

export type InfiniteTrackRewardKind = "skin" | "pickaxe" | "backBling" | "emote";

export interface InfiniteTrackReward {
  id: string;
  kind: InfiniteTrackRewardKind;
  /** 付与先コスメの id。 */
  cosmeticId: string;
  label: string;
  /** 解放に必要な連勝数。公式未確認のため null（付与保留）。 */
  requiredWins: number | null;
}

export const INFINITE_TRACK_REWARDS: InfiniteTrackReward[] = [
  {
    id: "infinite-starbloom-outfit",
    kind: "skin",
    cosmeticId: "infinite-starbloom",
    label: "Infinite Starbloom",
    requiredWins: null,
  },
  {
    id: "infinite-starbloom-pickaxe",
    kind: "pickaxe",
    cosmeticId: "pickaxe-infinite-starbloom",
    label: "Infinite Starbloom",
    requiredWins: null,
  },
  {
    id: "infinite-starbloom-back-bling",
    kind: "backBling",
    cosmeticId: "backbling-infinite-starbloom",
    label: "Infinite Starbloom",
    requiredWins: null,
  },
  {
    id: "infinite-glitter-emote",
    kind: "emote",
    cosmeticId: "infinite-glitter",
    label: "Infinite Glitter",
    requiredWins: null,
  },
];

const STREAK_KEY = "xcord:fortnite:infinite-track";

export interface InfiniteStreak {
  /** 現在の連勝数（負けで 0 に戻る）。 */
  current: number;
  /** 自己ベスト連勝数。 */
  best: number;
}

export function loadInfiniteStreak(): InfiniteStreak {
  try {
    if (typeof localStorage === "undefined") return { current: 0, best: 0 };
    const raw = localStorage.getItem(STREAK_KEY);
    if (!raw) return { current: 0, best: 0 };
    const parsed = JSON.parse(raw) as Partial<InfiniteStreak>;
    const current =
      typeof parsed.current === "number" && Number.isFinite(parsed.current)
        ? Math.max(0, Math.floor(parsed.current))
        : 0;
    const best =
      typeof parsed.best === "number" && Number.isFinite(parsed.best)
        ? Math.max(current, Math.floor(parsed.best))
        : current;
    return { current, best };
  } catch {
    return { current: 0, best: 0 };
  }
}

function saveInfiniteStreak(streak: InfiniteStreak): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(STREAK_KEY, JSON.stringify(streak));
  } catch {
    // 保存失敗時は無視（試合自体は続行できる）。
  }
}

function grantReward(reward: InfiniteTrackReward): void {
  switch (reward.kind) {
    case "skin":
      unlockSkin(reward.cosmeticId);
      break;
    case "pickaxe":
      unlockPickaxe(reward.cosmeticId);
      break;
    case "backBling":
      unlockBackBling(reward.cosmeticId);
      break;
    case "emote":
      unlockEmote(reward.cosmeticId);
      break;
  }
}

/**
 * 試合結果を連勝に反映する（applyMatchResult から1回だけ呼ぶ）。
 * 勝利で現在連勝 +1、敗北で 0。自己ベストが確定済み条件
 * （requiredWins が数値）に達した報酬だけ付与する。
 * 戻り値は更新後の連勝と、今回新たに条件を満たした報酬。
 */
export function recordInfiniteMatchResult(won: boolean): {
  streak: InfiniteStreak;
  granted: InfiniteTrackReward[];
} {
  const prev = loadInfiniteStreak();
  const current = won ? prev.current + 1 : 0;
  const streak: InfiniteStreak = {
    current,
    best: Math.max(prev.best, current),
  };
  saveInfiniteStreak(streak);
  const granted = INFINITE_TRACK_REWARDS.filter(
    (r) =>
      r.requiredWins !== null &&
      prev.best < r.requiredWins &&
      streak.best >= r.requiredWins,
  );
  for (const reward of granted) grantReward(reward);
  return { streak, granted };
}
