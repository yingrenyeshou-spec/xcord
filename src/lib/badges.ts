// Discordの「プロフィールバッジ」「Nitroアバターデコレーション」に着想を得た、
// このアプリ独自のフレーバー機能。データ定義のみを置き、アイコン(lucide-react)には依存しない。
// アイコンとの対応は components/badgeIcons.tsx 側で行う(そちらは "use client" 専用)。

// ユーザーが自分で着脱できるバッジ(すべて演出のみで、実際の課金要素はない)
export type EquippableBadgeId = "nitro" | "booster" | "bug_hunter" | "active_dev" | "hypesquad";

export const EQUIPPABLE_BADGE_IDS: EquippableBadgeId[] = [
  "nitro",
  "booster",
  "bug_hunter",
  "active_dev",
  "hypesquad",
];

// 自動付与バッジも含めた全バッジの見た目定義
export const BADGE_META: Record<string, { label: string; bg: string; fg: string }> = {
  staff: { label: "スタッフ", bg: "#5865f2", fg: "#ffffff" },
  nitro: { label: "Nitro", bg: "linear-gradient(135deg,#f47fff 0%,#7289da 55%,#5865f2 100%)", fg: "#ffffff" },
  booster: { label: "サーバーブースター", bg: "linear-gradient(135deg,#ff73fa,#c66bff)", fg: "#ffffff" },
  bug_hunter: { label: "バグハンター", bg: "#3ba55d", fg: "#ffffff" },
  active_dev: { label: "アクティブデベロッパー", bg: "#3b82f6", fg: "#ffffff" },
  hypesquad: { label: "HypeSquad イベント", bg: "linear-gradient(135deg,#fee75c,#f47fff)", fg: "#111214" },
  og: { label: "アーリーサポーター", bg: "#f0b232", fg: "#111214" },
};

export const MAX_EQUIPPED_BADGES = 4;

// アバターデコレーション(アバター周りのリング演出)のプリセット
export const AVATAR_DECORATION_IDS = ["aurora", "inferno", "bloom", "circuit", "frost"] as const;
export type AvatarDecorationId = (typeof AVATAR_DECORATION_IDS)[number];

export const AVATAR_DECORATION_LABELS: Record<AvatarDecorationId, string> = {
  aurora: "オーロラ",
  inferno: "インフェルノ",
  bloom: "ブルーム",
  circuit: "サーキット",
  frost: "フロスト",
};

export function isValidDecorationId(id: unknown): id is AvatarDecorationId {
  return typeof id === "string" && (AVATAR_DECORATION_IDS as readonly string[]).includes(id);
}

export function sanitizeBadgeIds(ids: unknown): EquippableBadgeId[] {
  if (!Array.isArray(ids)) return [];
  const allowed = new Set<string>(EQUIPPABLE_BADGE_IDS);
  const out: EquippableBadgeId[] = [];
  for (const id of ids) {
    if (typeof id === "string" && allowed.has(id) && !out.includes(id as EquippableBadgeId)) {
      out.push(id as EquippableBadgeId);
    }
    if (out.length >= MAX_EQUIPPED_BADGES) break;
  }
  return out;
}

// このアプリの「初期ユーザー」判定カットオフ(これより前の作成アカウントにアーリーサポーターバッジを自動付与)
const OG_CUTOFF_MS = Date.parse("2026-03-01T00:00:00Z");

// スタッフ/アーリーサポーターなど自動付与分と、ユーザーが装備した分をまとめて返す。
// 表示順: スタッフ → 装備中バッジ(登録順)→ アーリーサポーター
export function computeUserBadgeIds(user: {
  isAdmin?: boolean | null;
  createdAt?: string | Date | null;
  badges?: string[] | null;
}): string[] {
  const ids: string[] = [];
  if (user?.isAdmin) ids.push("staff");
  for (const id of sanitizeBadgeIds(user?.badges)) ids.push(id);
  if (user?.createdAt) {
    const createdMs = typeof user.createdAt === "string" ? Date.parse(user.createdAt) : user.createdAt.getTime();
    if (Number.isFinite(createdMs) && createdMs < OG_CUTOFF_MS) ids.push("og");
  }
  return ids;
}
