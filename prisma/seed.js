// 初期管理者アカウントを作成
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");

const prisma = new PrismaClient();

async function seedAdmin() {
  const username = "admin";
  const password = process.env.ADMIN_INITIAL_PASSWORD;
  if (!password || password.length < 16) {
    throw new Error("ADMIN_INITIAL_PASSWORD is required and must contain at least 16 characters");
  }
  const existing = await prisma.user.findUnique({ where: { username } });
  if (existing) {
    console.log("[seed] admin already exists");
    return;
  }
  const passwordHash = await bcrypt.hash(password, 10);
  await prisma.user.create({
    data: {
      username,
      displayName: "管理者",
      passwordHash,
      isAdmin: true,
      bio: "システム管理者アカウント。パスワード復旧の対応を行います。",
    },
  });
  console.log(`[seed] admin created — username: ${username}`);
  console.log("[seed] Set ADMIN_INITIAL_PASSWORD through a secret manager and rotate it after first login.");
}

// Xcord AI(@xcord)の専用ボットアカウントを作成。
// ログインは想定しておらず、AIメンション/AIチャンネル機能がAPI経由で投稿するために使う。
async function seedAiBot() {
  const username = process.env.AI_BOT_USERNAME || "xcord";
  const existing = await prisma.user.findUnique({ where: { username } });
  if (existing) {
    console.log("[seed] AI bot already exists");
    return;
  }
  const passwordHash = await bcrypt.hash(`${Date.now()}-${Math.random()}`, 10);
  await prisma.user.create({
    data: {
      username,
      displayName: "Xcord AI",
      passwordHash,
      isBot: true,
      isVerified: true,
      badges: ["ai"],
      bio: "Xcordの公式AIアシスタントです。@xcord とメンションすると返信します。",
    },
  });
  console.log(`[seed] AI bot created — username: ${username}`);
}

async function main() {
  await seedAdmin();
  await seedAiBot();
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
