/*
 * XCORD boot recovery (server.js side).
 *
 * DBが落ちている状態で起動した場合、startスクリプトの `prisma migrate deploy`
 * は失敗してスキップされる（package.json の start は DBダウンでも起動する）。
 * そのままだとDBが復旧してもスキーマとデータが古いままになるため、ここが
 * バックグラウンドで60秒ごとにDB到達を確認し、繋がった時点で
 * `migrate deploy` → `restoreFromB2.js` を再実行する。成功したら止まる。
 * restoreはマーカーテーブルで冪等、XCORD_AUTO_RESTORE=true のときのみ実働する。
 * DBがずっと落ちている間は SELECT 1 が失敗するだけで、何もしない。
 */
const { execFile } = require("child_process");
const { PrismaClient } = require("@prisma/client");

const RETRY_MS = 60000;

let started = false;
let done = false;
let loggedDown = false;

function run(cmd, args) {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { timeout: 180000 }, (err, stdout, stderr) => {
      if (stdout) process.stdout.write(stdout);
      if (stderr) process.stderr.write(stderr);
      resolve(!err);
    });
    child.on("error", () => resolve(false));
  });
}

function scheduleNext(prisma, attempt) {
  const timer = setTimeout(() => {
    void attempt();
  }, RETRY_MS);
  if (typeof timer.unref === "function") timer.unref();
}

async function startBootRecovery() {
  if (started) return;
  started = true;
  const prisma = new PrismaClient();

  const attempt = async () => {
    if (done) return;
    try {
      await prisma.$queryRaw`SELECT 1`;
    } catch {
      if (!loggedDown) {
        console.log("[boot-recovery] database unreachable; will retry migrate + restore every 60s");
        loggedDown = true;
      }
      scheduleNext(prisma, attempt);
      return;
    }
    loggedDown = false;
    console.log("[boot-recovery] database reachable; running migrate deploy + B2 restore");
    const migrated = await run("npx", ["prisma", "migrate", "deploy"]);
    if (!migrated) {
      console.error("[boot-recovery] migrate deploy failed; will retry in 60s");
      scheduleNext(prisma, attempt);
      return;
    }
    const restored = await run("node", ["scripts/restoreFromB2.js"]);
    if (!restored) {
      console.error("[boot-recovery] B2 restore failed; will retry in 60s");
      scheduleNext(prisma, attempt);
      return;
    }
    done = true;
    console.log("[boot-recovery] migrate + restore completed; stopping retries");
    await prisma.$disconnect().catch(() => {});
  };

  // startスクリプト側が起動直後に既に試しているため、初回は少し待つ。
  const first = setTimeout(() => {
    void attempt();
  }, 30000);
  if (typeof first.unref === "function") first.unref();
}

module.exports = { startBootRecovery };
