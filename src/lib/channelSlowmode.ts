import { prisma } from "./prisma";

// 2026-12-15 日次スイープ低優先: スローモード判定の原子化。
// 従来は「直近の自メッセージ確認 → (ボディ解析・各種チェック) → 作成」が
// 非原子で、並行送信 (送信 RL の上限 8 件まで) が全て判定を通過できた。
// 判定と作成を (チャンネル, ユーザー) 単位の advisory lock を取った
// 同じトランザクション内で行い、直列化する。通常送信・転送・
// フォーラム投稿で同じ lockKey 形式 (slowmode:<channelId>:<userId>) を
// 使うため、経路をまたいだ並行送信も同じロックで直列化される。
// 事前の通常判定 (fast-path) は各ルートに残し、ここは作成直前の
// 最終判定として使う。

export function slowmodeRemainSeconds(slowmodeSeconds: number, lastAt: Date, now = Date.now()): number {
  return Math.ceil(slowmodeSeconds - (now - new Date(lastAt).getTime()) / 1000);
}

export async function createWithSlowmode<T>(opts: {
  channelId: string;
  userId: string;
  slowmodeSeconds: number;
  // ロック取得後に「直近の自投稿時刻」を引く。対象は経路ごとに違う
  // (通常送信・転送は対象チャンネルの自メッセージ、フォーラム投稿は
  // 親フォーラム配下の自スレッド作成時刻)。
  findLastAt: (tx: any) => Promise<Date | null>;
  create: (tx: any) => Promise<T>;
}): Promise<{ ok: true; value: T } | { ok: false; remain: number }> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"slowmode:" + opts.channelId + ":" + opts.userId}))`;
    const lastAt = await opts.findLastAt(tx);
    if (lastAt) {
      const remain = slowmodeRemainSeconds(opts.slowmodeSeconds, lastAt);
      if (remain > 0) return { ok: false as const, remain };
    }
    return { ok: true as const, value: await opts.create(tx) };
  });
}

// 通常送信・転送用: 対象チャンネルでの直近の自メッセージ時刻。
export async function lastOwnMessageAt(tx: any, channelId: string, userId: string): Promise<Date | null> {
  const last = await tx.channelMessage.findFirst({
    where: { channelId, userId },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return last?.createdAt ?? null;
}
