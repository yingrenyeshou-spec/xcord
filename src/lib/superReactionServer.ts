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
// 2026-12-13 連続スイープ 1941 #17: 判定と作成を同じトランザクションで
// 行えるよう、クライアント (prisma / tx) を差し替え可能にする。
type SuperCountClient = {
  superReactionUsage: { count: (args: any) => Promise<any> };
  postReaction: { count: (args: any) => Promise<any> };
  channelReaction: { count: (args: any) => Promise<any> };
  dMReaction: { count: (args: any) => Promise<any> };
  groupMessageReaction: { count: (args: any) => Promise<any> };
};

export async function countTodaySuperReactions(userId: string, client: SuperCountClient = prisma): Promise<number> {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const where = { userId, emoji: { startsWith: SUPER_PREFIX }, createdAt: { gte: start } };
  const [ledger, ...counts] = await Promise.all([
    // 1941 #17: 台帳 (解除で戻らない) と現存行数の大きい方を使う。
    // 台帳導入前に今日付けた分は現存行数で拾い、導入後は台帳が正になる。
    client.superReactionUsage.count({ where: { userId, createdAt: { gte: start } } }),
    client.postReaction.count({ where }),
    client.channelReaction.count({ where }),
    client.dMReaction.count({ where }),
    client.groupMessageReaction.count({ where }),
  ]);
  const existing = counts.reduce((sum, n) => sum + (typeof n === "number" ? n : 0), 0);
  return Math.max(typeof ledger === "number" ? ledger : 0, existing);
}

// サーバー側：日次上限に達していたら false（ルート側で 429 を返す）。
export async function checkSuperDailyLimit(userId: string, client: SuperCountClient = prisma): Promise<boolean> {
  const used = await countTodaySuperReactions(userId, client);
  return used < SUPER_DAILY_LIMIT;
}

// 2026-12-13 連続スイープ 1941 #17: 上限判定と作成が非原子で、並行送信が
// 全て判定を通過して上限を超えられた。作成トランザクションの先頭で
// ユーザー単位の advisory lock を取り、ロック内で数え直してから作成する
// こと (4面すべて同じキーで直列化する)。
// 「付ける→外す」で現存行数が戻る問題は SuperReactionUsage 台帳で塞ぐ
// (作成トランザクション内で recordSuperReactionUsage を呼ぶこと)。
export async function lockSuperReactionUser(
  tx: { $executeRaw: (strings: TemplateStringsArray, ...values: any[]) => Promise<unknown> },
  userId: string
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"super-reaction:" + userId}))`;
}

// 1941 #17: スーパー作成と同じトランザクションで台帳へ1行残す。
export async function recordSuperReactionUsage(
  tx: { superReactionUsage: { create: (args: any) => Promise<unknown> } },
  userId: string,
  surface: "post" | "channel" | "dm" | "group",
  targetId?: string
): Promise<void> {
  await tx.superReactionUsage.create({ data: { userId, surface, targetId: targetId ?? null } });
}
