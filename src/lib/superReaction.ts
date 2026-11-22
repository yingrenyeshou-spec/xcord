// スーパーリアクション（DiscordのE提案）。
// Discordでは長押しで「スーパー」化した大きなリアクションが付けられる。
// xcordのリアクション行（PostReaction / ChannelReaction / DMReaction /
// GroupMessageReaction）には isSuper 列がないため、今回はスキーマ変更なしで
// emoji 文字列に `super:` プレフィックスを付けて保存する方式で載せる
// （DM暗号の `dm2:<keyId>:` と同じ、既存フィールドへのエンコードの前例）。
// 将来マイグレーションを入れる時はこのプレフィックスを isSuper 列へ移行すること。
// 表示側は baseEmoji() で剥がして描画するため、ユーザーには `super:` は見えない。
// いいね件数（❤️ の行数）は完全一致で数えるため、スーパーいいねは件数を水増ししない。

export const SUPER_PREFIX = "super:";
// 1人1日あたりのスーパー回数（連打・スパム防止。Discordのスーパーにも回数制限がある）。
export const SUPER_DAILY_LIMIT = 5;

export function isSuperEmoji(emoji: string): boolean {
  return typeof emoji === "string" && emoji.startsWith(SUPER_PREFIX);
}

export function baseEmoji(emoji: string): string {
  return isSuperEmoji(emoji) ? emoji.slice(SUPER_PREFIX.length) : emoji;
}

const CUSTOM_EMOJI_RE = /^:([a-zA-Z0-9_]+):$/;

// スーパーにできるのはUnicode絵文字1文字だけ。カスタム絵文字（:name:）は
// プレフィックス付きだとAPIの16文字制限に引っかかる場合があるため対象外。
export function isSuperEligible(emoji: string): boolean {
  if (!emoji || isSuperEmoji(emoji) || CUSTOM_EMOJI_RE.test(emoji)) return false;
  try {
    // 判定条件は validation.ts の isValidReactionEmoji と同じにする
    // （絵文字基字・国旗・キーキャップ・©®）。
    const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
    const segments = [...segmenter.segment(emoji)];
    if (segments.length !== 1) return false;
    const cluster = segments[0].segment;
    if (/\p{Extended_Pictographic}/u.test(cluster)) return true;
    if (/^\p{Regional_Indicator}{2}$/u.test(cluster)) return true; // 国旗 (🇯🇵 等)
    if (/^[#*0-9]\uFE0F?\u20E3$/u.test(cluster)) return true; // キーキャップ (1️⃣ 等)
    if (/^[©®]\uFE0F?$/u.test(cluster)) return true; // ©️ ®️
    return false;
  } catch {
    return false;
  }
}

// 通常絵文字 → スーパー絵文字。対象外ならそのまま返す。
export function toSuperEmoji(emoji: string): string {
  return isSuperEligible(emoji) ? `${SUPER_PREFIX}${emoji}` : emoji;
}

// スーパー⇔通常の切替後の絵文字を返す（長押しトグル用）。
export function toggleSuperEmoji(emoji: string): string {
  if (isSuperEmoji(emoji)) return baseEmoji(emoji);
  return toSuperEmoji(emoji);
}

// サーバー側：そのユーザーが今日付けたスーパーの件数を数える。
// delegate は各リアクションモデルの Prisma デリゲート
// （prisma.postReaction / channelReaction / dMReaction / groupMessageReaction）。
// Prisma の count の戻り値型はモデルごとに `number | {}` を含むため、
// 厳密な型付けはせず any で受ける（戻り値は number か確認して返す）。
export async function countTodaySuperReactions(delegate: any, userId: string): Promise<number> {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const n = await delegate.count({
    where: { userId, emoji: { startsWith: SUPER_PREFIX }, createdAt: { gte: start } },
  });
  return typeof n === "number" ? n : 0;
}

// サーバー側：日次上限に達していたら false（ルート側で 429 を返す）。
export async function checkSuperDailyLimit(delegate: any, userId: string): Promise<boolean> {
  const used = await countTodaySuperReactions(delegate, userId);
  return used < SUPER_DAILY_LIMIT;
}
