// Xcord AI(@Xcord)専用ユーザーまわりのヘルパー。
// prisma/seed.js で作成される固定ユーザーを、必要な場所から使い回す。

import { prisma } from "./prisma";
import { logger } from "./logger";

export const AI_USERNAME = process.env.AI_BOT_USERNAME || "xcord";
export const AI_DISPLAY_NAME = "Xcord AI";

let cachedAiUserId: string | null = null;

// AIユーザーをid付きで取得する。存在しない場合は(seed未実行などの保険として)自動作成する。
export async function getAiUser() {
  if (cachedAiUserId) {
    const cached = await prisma.user.findUnique({ where: { id: cachedAiUserId } });
    if (cached) return cached;
    cachedAiUserId = null;
  }

  let user = await prisma.user.findUnique({ where: { username: AI_USERNAME } });
  if (!user) {
    // ランダムなpasswordHashを入れておく(ログイン不可・API経由での投稿のみ利用)
    const bcrypt = await import("bcryptjs");
    const passwordHash = await bcrypt.hash(`${Date.now()}-${Math.random()}`, 10);
    try {
      user = await prisma.user.create({
        data: {
          username: AI_USERNAME,
          displayName: AI_DISPLAY_NAME,
          passwordHash,
          bio: "Xcordの公式AIアシスタントです。@Xcord とメンションすると返信します。",
          isBot: true,
          isVerified: true,
          badges: ["ai"],
        },
      });
      logger.info("AI bot user created", { username: AI_USERNAME });
    } catch (err) {
      // 同時作成レース対策: すでに他プロセスが作っていたら読み直す
      user = await prisma.user.findUnique({ where: { username: AI_USERNAME } });
      if (!user) throw err;
    }
  }
  cachedAiUserId = user.id;
  return user;
}

// 本文に @Xcord (AIユーザー名)へのメンションが含まれているか
export function isAiMentioned(content: string): boolean {
  const re = new RegExp(`@${AI_USERNAME}\\b`, "i");
  return re.test(content);
}

// メンション部分を除いた本文(LLMに渡す際にノイズを減らすため)
export function stripAiMention(content: string): string {
  const re = new RegExp(`@${AI_USERNAME}\\b`, "gi");
  return content.replace(re, "").trim();
}
