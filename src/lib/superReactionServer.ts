// スーパーリアクションのサーバー側集計。Prisma を使うためサーバー専用。
// クライアントから import される superReaction.ts とは別ファイルにすること
// （superReaction.ts に Prisma を置くとブラウザバンドルに混ざって
// ホーム画面が PrismaClient エラーで落ちる。2026-12-06 発覚）。
import { prisma } from "@/lib/prisma";
import { SUPER_DAILY_LIMIT, SUPER_PREFIX } from "./superReaction";

// サーバー側：そのユーザーが今日付けたスーパーの件数を数える。
// 2026-11-29 連続スイープ 2141 #7: 従来は呼び出し元が渡した1テーブルの
// デリゲートしか数えず、面ごとに5回＝最大20回/日になっていた。
// 「1人1日あたり5回」の通りにするため、4つのリアクションテーブル
// （PostReaction / ChannelReaction / DMReaction / GroupMessageReaction）を
// 横断して合計する。共有カウンターではなく既存行の集計のまま
// （スキーマ変更なし・既存の super: プレフィックス方式を維持）。
export async function countTodaySuperReactions(userId: string): Promise<number> {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const where = { userId, emoji: { startsWith: SUPER_PREFIX }, createdAt: { gte: start } };
  const counts = await Promise.all([
    prisma.postReaction.count({ where }),
    prisma.channelReaction.count({ where }),
    prisma.dMReaction.count({ where }),
    prisma.groupMessageReaction.count({ where }),
  ]);
  return counts.reduce((sum, n) => sum + (typeof n === "number" ? n : 0), 0);
}

// サーバー側：日次上限に達していたら false（ルート側で 429 を返す）。
export async function checkSuperDailyLimit(userId: string): Promise<boolean> {
  const used = await countTodaySuperReactions(userId);
  return used < SUPER_DAILY_LIMIT;
}
