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
// 復旧が終わらなかった場合の再試行間隔。60秒ごとだと restoreFromB2.js が
// 毎回 B2 のリスト+スナップショット再DLを繰り返し、その日の無料枠
// (Class B 2,500件/日)を食い潰してイベントリプレイが進まなくなる。
// restore 側にも日次予算があるため、ここは15分間隔で十分。
const RESTORE_RETRY_MS = 15 * 60 * 1000;
const RESTORE_MARKER_ID = "b2-logical-restore-v1";
// 2026-11-18: 02:56 の復旧が 9月10日時点の投稿で止まったままマーカーだけ
// 残った（B2 の Class B キャップ超過でイベントリプレイが途中で死んだ疑い）。
// マーカーがあっても投稿の最新日時が古ければ、復旧が不完全だったものとして
// 1回だけマーカーを消して再復旧する。強制はこのIDの行で1回きり（無限ループ防止）。
const FORCE_MARKER_ID = "b2-logical-restore-v1-forced-2026-11-18";
const STALE_POST_DAYS = 30;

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

function scheduleNext(prisma, attempt, ms = RETRY_MS) {
  const timer = setTimeout(() => {
    void attempt();
  }, ms);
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
  // マーカーはあるが投稿の最新日時が古い＝復旧が途中で止まった疑い。
  // 1回だけマーカーを消して再復旧する（強制マーカー行で1回きり）。
  try {
    const forced = await prisma.$queryRawUnsafe(
      `SELECT 1 FROM "XcordRestoreRun" WHERE "id" = '${FORCE_MARKER_ID}' LIMIT 1`
    );
    if (!forced.length) {
      const newest = await prisma.$queryRawUnsafe(
        `SELECT MAX("createdAt") AS "max" FROM "Post"`
      );
      const max = newest?.[0]?.max ? new Date(newest[0].max) : null;
      const staleAt = new Date(Date.now() - STALE_POST_DAYS * 24 * 60 * 60 * 1000);
      if (!max || max < staleAt) {
        console.log(
          `[boot-recovery] restore marker exists but newest post is ${max ? max.toISOString() : "none"}; forcing one re-restore`
        );
        await prisma.$executeRawUnsafe(
          `INSERT INTO "XcordRestoreRun" ("id") VALUES ('${FORCE_MARKER_ID}') ON CONFLICT ("id") DO NOTHING`
        );
        await prisma.$executeRawUnsafe(
          `DELETE FROM "XcordRestoreRun" WHERE "id" = '${RESTORE_MARKER_ID}'`
        );
        return "restore";
      }
    }
  } catch (err) {
    console.error(`[boot-recovery] stale-restore check failed: ${err instanceof Error ? err.message : String(err)}`);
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
    } else if (again === "restore") {
      // 復旧が終わっていない: 60秒ごとの再試行は B2 無料枠を浪費するため
      // 15分間隔にする。restore 側が日次予算で止まっている場合は
      // 翌日の枠リセット後に進む。
      console.log("[boot-recovery] restore still incomplete; next attempt in 15 min (B2 daily budget)");
      scheduleNext(prisma, attempt, RESTORE_RETRY_MS);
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
