// 「xcord」アカウントの表示名とパスワードを更新するワンショットスクリプト。
//
// 使い方(Renderの場合):
//   1. Render のダッシュボード → 対象サービス → "Shell" タブを開く
//   2. 以下を実行:
//        node scripts/update-xcord-account.js
//
// 使い方(ローカルの場合):
//   1. .env に本番の DATABASE_URL をセット(取り扱い注意)
//   2. node scripts/update-xcord-account.js を実行
//
// このスクリプトは:
//   - username: "xcord" のアカウントの displayName を "Xcord" に変更
//   - パスワードを下記 NEW_PASSWORD に変更(ログイン可能になります)
// アイコン画像は、パスワード設定後にそのアカウントでログインし、
// 設定画面からアバターをアップロードしてください(画像アップロードはImageKit経由のため、
// このスクリプト単体では設定できません)。

const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");

const prisma = new PrismaClient();

const USERNAME = process.env.TARGET_USERNAME || "xcord";
const NEW_DISPLAY_NAME = "Xcord";
const NEW_PASSWORD = process.env.NEW_PASSWORD;
if (!NEW_PASSWORD || NEW_PASSWORD.length < 16) {
  throw new Error("NEW_PASSWORD must be supplied and contain at least 16 characters");
}

async function main() {
  const user = await prisma.user.findUnique({ where: { username: USERNAME } });
  if (!user) {
    console.error(`[update] ユーザー "${USERNAME}" が見つかりませんでした`);
    process.exit(1);
  }

  const passwordHash = await bcrypt.hash(NEW_PASSWORD, 10);

  await prisma.user.update({
    where: { username: USERNAME },
    data: {
      displayName: NEW_DISPLAY_NAME,
      passwordHash,
    },
  });

  console.log(`[update] "${USERNAME}" を更新しました`);
  console.log(`[update]   表示名: ${NEW_DISPLAY_NAME}`);
  console.log("[update] ⚠️ ログイン後は設定画面からアバター画像をアップロードしてください");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
