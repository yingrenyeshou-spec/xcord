// 未読集計の N+1 解消（P0-10）。
// 従来はチャンネル/グループごとに `count` を 1 回ずつ発行していた。
// しきい値（チャンネルごとの既読位置）はチャンネルごとに違うため、
// しきい値一覧を unnest して JOIN する生 SQL 1 回で集計する。
// 生 SQL が何らかの理由で失敗した場合は従来の逐次 count にフォールバックし、
// 未読数が表示されなくなる（500 エラーになる）事態だけは避ける。
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { notExpiredWhere } from "./dmPrivacy";
import { getBidirectionalBlockedIds } from "./blockPairLock";

export type UnreadThreshold = { key: string; since: Date };

async function countUnreadByKey({
  table,
  me,
  thresholds,
}: {
  table: "ChannelMessage" | "GroupMessage";
  me: string;
  thresholds: UnreadThreshold[];
}): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (thresholds.length === 0) return result;
  const keys = thresholds.map((t) => t.key);
  const sinces = thresholds.map((t) => t.since.toISOString());
  try {
    // テーブル名・カラム名は呼び出し側の固定文字列のみ（ユーザー入力は含まない）。
    // 値はすべてパラメータ化している。
    // しきい値のペア (key, since) は WITH ORDINALITY で位置を合わせて JOIN する。
    // （以前の ROWS FROM 形式は Render の Postgres で構文エラーになったため使わない。
    //  同様に、複数引数の UNNEST に列定義を付けた形式も Postgres が拒否する。）
    const rows =
      table === "ChannelMessage"
        ? await prisma.$queryRaw<{ channelId: string; count: number }[]>(Prisma.sql`
            SELECT m."channelId" AS "channelId", COUNT(*)::int AS "count"
            FROM "ChannelMessage" AS m
            JOIN unnest(ARRAY[${Prisma.join(keys)}]::text[]) WITH ORDINALITY AS k("channelId", ord)
              ON k."channelId" = m."channelId"
            JOIN unnest(ARRAY[${Prisma.join(sinces)}]::timestamptz[]) WITH ORDINALITY AS s("since", ord)
              ON s.ord = k.ord
            WHERE m."userId" <> ${me}
              AND m."createdAt" > s."since"
              -- 2026-12-13 連続スイープ 1541 #6: システム行と、履歴GETで
              -- 隠れる作者 (ミュート＋双方向ブロック) は未読に数えない。
              AND NOT m."isSystem"
              AND m."userId" NOT IN (SELECT "mutedId" FROM "Mute" WHERE "muterId" = ${me})
              AND m."userId" NOT IN (SELECT "blockedId" FROM "Block" WHERE "blockerId" = ${me})
              AND m."userId" NOT IN (SELECT "blockerId" FROM "Block" WHERE "blockedId" = ${me})
            GROUP BY m."channelId"
          `)
        : await prisma.$queryRaw<{ conversationId: string; count: number }[]>(Prisma.sql`
            SELECT m."conversationId" AS "conversationId", COUNT(*)::int AS "count"
            FROM "GroupMessage" AS m
            JOIN unnest(ARRAY[${Prisma.join(keys)}]::text[]) WITH ORDINALITY AS k("conversationId", ord)
              ON k."conversationId" = m."conversationId"
            JOIN unnest(ARRAY[${Prisma.join(sinces)}]::timestamptz[]) WITH ORDINALITY AS s("since", ord)
              ON s.ord = k.ord
            WHERE m."senderId" <> ${me}
              AND m."createdAt" > s."since"
              -- 2026-12-11 連続スイープ 1341 #7: システムメッセージ行は未読に
              -- 数えない (画面の「ここから新着」区切りも !m.isSystem で対象外)。
              AND NOT m."isSystem"
              -- 消えるメッセージ: 期限切れ (expiresAt <= now) は未読に数えない。
              -- GroupMessage にのみ expiresAt がある (ChannelMessage には無い)。
              AND (m."expiresAt" IS NULL OR m."expiresAt" > NOW())
              -- 2026-11-24 1341 #6: ブロック関係のある送信者のメッセージは
              -- 未読に数えない。
              -- 2026-12-14 連続スイープ 2141 #3: 双方向除外。従来は
              -- 自分がブロックした側だけ除外し、被ブロック側の未読が
              -- ブロックした側の送信で増えていた (履歴・一覧と統一)。
              AND m."senderId" NOT IN (SELECT "blockedId" FROM "Block" WHERE "blockerId" = ${me})
              AND m."senderId" NOT IN (SELECT "blockerId" FROM "Block" WHERE "blockedId" = ${me})
            GROUP BY m."conversationId"
          `);
    for (const row of rows as Array<{ channelId?: string; conversationId?: string; count: number }>) {
      const key = row.channelId ?? row.conversationId;
      if (key) result.set(key, Number(row.count) || 0);
    }
    return result;
  } catch (err) {
    console.error(`[unreadCounts] aggregate ${table} count failed, falling back to per-key counts`, err);
  }
  // フォールバック: 従来通りの逐次 count（遅いが正しい）
  // 2026-11-24 1341 #6: 集計 SQL 分岐と同じく、ブロックした送信者の
  // メッセージは未読に数えない (グループのみ)。
  // #3: フォールバックも集計 SQL と同じ双方向除外。
  const blockedIds = table === "GroupMessage" ? await getBidirectionalBlockedIds(prisma, me) : [];
  // 2026-12-13 連続スイープ 1541 #6: フォールバックでもチャンネル側に
  // ミュート＋双方向ブロックの除外を付ける (集計SQL分岐と同じ)。
  const channelExcludedIds =
    table === "ChannelMessage"
      ? Array.from(
          new Set([
            ...(await prisma.mute.findMany({ where: { muterId: me }, select: { mutedId: true } })).map((m) => m.mutedId),
            ...(await prisma.block.findMany({ where: { blockerId: me }, select: { blockedId: true } })).map((b) => b.blockedId),
            ...(await prisma.block.findMany({ where: { blockedId: me }, select: { blockerId: true } })).map((b) => b.blockerId),
          ])
        )
      : [];
  const counts = await Promise.all(
    thresholds.map((t) =>
      table === "ChannelMessage"
        ? prisma.channelMessage.count({
            where: {
              channelId: t.key,
              createdAt: { gt: t.since },
              isSystem: false,
              userId: { not: me, ...(channelExcludedIds.length > 0 ? { notIn: channelExcludedIds } : {}) },
            },
          })
        : prisma.groupMessage.count({
            // 消えるメッセージ: 期限切れは未読に数えない (集計 SQL 分岐と同じ条件)。
            where: {
              conversationId: t.key,
              createdAt: { gt: t.since },
              // 2026-12-11 連続スイープ 1341 #7: 集計 SQL 分岐と同じく、
              // システムメッセージ行は未読に数えない。
              isSystem: false,
              senderId: { not: me, ...(blockedIds.length > 0 ? { notIn: blockedIds } : {}) },
              ...notExpiredWhere(),
            },
          })
    )
  );
  thresholds.forEach((t, i) => result.set(t.key, counts[i]));
  return result;
}

export function countChannelUnread(
  me: string,
  thresholds: { channelId: string; since: Date }[]
): Promise<Map<string, number>> {
  return countUnreadByKey({
    table: "ChannelMessage",
    me,
    thresholds: thresholds.map((t) => ({ key: t.channelId, since: t.since })),
  });
}

export function countGroupUnread(
  me: string,
  thresholds: { conversationId: string; since: Date }[]
): Promise<Map<string, number>> {
  return countUnreadByKey({
    table: "GroupMessage",
    me,
    thresholds: thresholds.map((t) => ({ key: t.conversationId, since: t.since })),
  });
}
