// BeReal 風投稿のリアクション絵文字 (サーバー検証・UI 共通)。
export const BDR_REACTION_EMOJIS = ["❤️", "😂", "😮", "😢", "🔥", "👍"] as const;
export type BdrReactionEmoji = (typeof BDR_REACTION_EMOJIS)[number];
