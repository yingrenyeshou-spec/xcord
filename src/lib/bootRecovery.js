/*
 * XCORD boot recovery (server.js side).
 *
 * DBが落ちている状態で起動した場合、startスクリプトの `prisma migrate deploy`
 * は失敗してスキップされる（package.json の start は DBダウンでも起動する）。
 * そのままだとDBが復旧してもスキーマとデータが古いままになるため、ここが
 * バックグラウンドで60秒ごとにDB到達を確認し、必要な場合のみ
 * `migrate deploy` → `restoreFromB2.js` を再実行する。成功したら止まる。
 *
 * 重要：無料インスタンス（512MB）では、稼働中のサーバーの横で重い子プロセス
 * （npx prisma / restore）を起動するとメモリ不足でインスタンスごと落ちる
 * 可能性がある。そのため、子プロセスを起動する前にプロセス内で安価に確認する。
 *  - SELECT 1 が通らない → DBダウン。何もしないで60秒後に再試行。
 *  - マイグレーションが全て適用済み かつ 復旧マーカーがある → 何もしない。
 *    （通常起動ではここで終わる。子プロセスは一切起動しない）
 *  - 足りないものがある場合のみ、不足分だけ子プロセスで実行する。
 * restoreはマーカーテーブルで冪等、XCORD_AUTO_RESTORE=true のときのみ実働する。
 */
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const { PrismaClient } = require("@prisma/client");

const RETRY_MS = 60000;
const RESTORE_MARKER_ID = "b2-logical-restore-v1";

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

function localMigrationNames() {
  try {
    const dir = path.join(__dirname, "..", "..", "prisma", "migrations");
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

// "down" | "migrate" | "restore" | null（何も不要）
async function needsRecovery(prisma) {
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    return "down";
  }
  // マイグレーションの適用状況（プロセス内で確認）
  const local = localMigrationNames();
  let applied = [];
  try {
    applied = await prisma.$queryRaw`SELECT migration_name FROM _prisma_migrations`;
  } catch {
    return "migrate"; // テーブル自体がない＝未適用
  }
  const appliedSet = new Set(applied.map((r) => r.migration_name));
  if (local.some((m) => !appliedSet.has(m))) return "migrate";
  // 復旧マーカー（プロセス内で確認）
  try {
    const marker = await prisma.$queryRawUnsafe(
      `SELECT 1 FROM "XcordRestoreRun" WHERE "id" = '${RESTORE_MARKER_ID}' LIMIT 1`
    );
    if (!marker.length) return "restore";
  } catch {
    return "restore"; // マーカーテーブルがない＝未復旧
  }
  return null;
}

async function startBootRecovery() {
  if (started) return;
  started = true;
  const prisma = new PrismaClient();

  const attempt = async () => {
    if (done) return;
    let need;
    try {
      need = await needsRecovery(prisma);
    } catch (err) {
      console.error(`[boot-recovery] check failed: ${err instanceof Error ? err.message : String(err)}`);
      scheduleNext(prisma, attempt);
      return;
    }
    if (need === "down") {
      if (!loggedDown) {
        console.log("[boot-recovery] database unreachable; will retry every 60s");
        loggedDown = true;
      }
      scheduleNext(prisma, attempt);
      return;
    }
    loggedDown = false;
    if (need === null) {
      done = true;
      console.log("[boot-recovery] migrations + restore already applied; nothing to do");
      await prisma.$disconnect().catch(() => {});
      return;
    }
    console.log(`[boot-recovery] database reachable; ${need} needed`);
    if (need === "migrate") {
      const migrated = await run("npx", ["prisma", "migrate", "deploy"]);
      if (!migrated) {
        console.error("[boot-recovery] migrate deploy failed; will retry in 60s");
        scheduleNext(prisma, attempt);
        return;
      }
    }
    if (need === "migrate" || need === "restore") {
      const restored = await run("node", ["scripts/restoreFromB2.js"]);
      if (!restored) {
        console.error("[boot-recovery] B2 restore failed; will retry in 60s");
        scheduleNext(prisma, attempt);
        return;
      }
    }
    // 再確認して、まだ不足があれば次回へ。なければ完了。
    const again = await needsRecovery(prisma).catch(() => "down");
    if (again === null) {
      done = true;
      console.log("[boot-recovery] migrate + restore completed; stopping retries");
      await prisma.$disconnect().catch(() => {});
    } else {
      scheduleNext(prisma, attempt);
    }
  };

  // startスクリプト側が起動直後に既に試しているため、初回は少し待つ。
  const first = setTimeout(() => {
    void attempt();
  }, 30000);
  if (typeof first.unref === "function") first.unref();
}

module.exports = { startBootRecovery };
