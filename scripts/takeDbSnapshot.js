/*
 * Take a whole-database snapshot with pg_dump and upload it to B2.
 *
 * Design (2026-11-20, user decision: "数日かかる復旧をそもそも作らない"):
 *   The old restore path downloads ~3,595 event files one by one. B2's free
 *   Class B budget (2,500/day) makes that take 2+ days. This script instead
 *   takes a single pg_dump (custom format, compressed) of the whole database
 *   and uploads it as ONE object, plus a small manifest.json that records
 *   the snapshot time and the last BackupEvent position.
 *   scripts/restoreFromB2.js then restores: download the dump once,
 *   pg_restore it, run `prisma migrate deploy` for newer migrations, and
 *   replay only the events after the snapshot. Total Class B use is a
 *   handful of transactions instead of thousands.
 *
 *   The per-table logical snapshots + full event replay remain as a fallback
 *   (used when no db snapshot exists or the dump is unusable).
 *
 * Usage:
 *   DATABASE_URL=... B2_BUCKET_NAME=... B2_ENDPOINT=... B2_REGION=...
 *   B2_KEY_ID=... B2_APPLICATION_KEY=...
 *   node scripts/takeDbSnapshot.js
 *
 * Env knobs:
 *   B2_BACKUP_PREFIX            (default "xcord")
 *   B2_DB_SNAPSHOT_KEEP         generations to keep (default 7)
 *   B2_DB_SNAPSHOT_MIN_INTERVAL_MS  skip if the newest snapshot is younger
 *                               than this (default 1h; prevents duplicates)
 *
 * Requirements:
 *   - pg_dump in PATH (postgresql-client). On Render, add it to the build
 *     command, e.g. `apt-get update && apt-get install -y postgresql-client`
 *     before `npm ci`. Without it this script exits 2 with a clear message.
 *   - The script refuses to snapshot a fresh/unrestored database (no restore
 *     marker and 0 posts): snapshotting an empty DB would poison the chain
 *     with an empty "newest" snapshot.
 *
 * Exit codes: 0 = snapshot taken (or skipped: too recent / fresh DB),
 *             1 = failed, 2 = pg_dump not available.
 */
const { execFile } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { PrismaClient } = require("@prisma/client");
const { putB2Object, listB2Objects, deleteB2Object } = require("../src/lib/externalBackupWorker");

const prisma = new PrismaClient();
const PREFIX = String(process.env.B2_BACKUP_PREFIX || "xcord").replace(/^\/+|\/+$/g, "");
const KEEP = Math.max(1, Number(process.env.B2_DB_SNAPSHOT_KEEP || 7));
const MIN_INTERVAL_MS = Math.max(0, Number(process.env.B2_DB_SNAPSHOT_MIN_INTERVAL_MS || 60 * 60 * 1000));
const SNAPSHOT_DIR = "db-snapshots";
const DUMP_NAME = "db.dump";
const MANIFEST_NAME = "manifest.json";
const FORMAT = "xcord-db-snapshot-v1";
// pg_dump / pg_restore のタイムアウト。現行 DB は小さいが、将来の肥大化に備える。
const CMD_TIMEOUT_MS = 30 * 60 * 1000;

function sha256(data) { return crypto.createHash("sha256").update(data).digest("hex"); }
function nowKey(d) { return d.toISOString().replace(/[:.]/g, "-"); }
function execFileAsync(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: CMD_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(`${cmd} failed: ${err.message}\n${String(stderr || "").slice(0, 2000)}`);
        e.code = err.code;
        reject(e);
      } else resolve({ stdout, stderr });
    });
  });
}
async function which(cmd) {
  try {
    await execFileAsync("which", [cmd]);
    return true;
  } catch { return false; }
}
function parseSnapshotDirTime(key) {
  const m = String(key).match(/\/db-snapshots\/(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\//);
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("[snapshot] DATABASE_URL is required");
    process.exitCode = 1;
    return;
  }
  if (!process.env.B2_BUCKET_NAME || !process.env.B2_KEY_ID || !process.env.B2_APPLICATION_KEY || !process.env.B2_ENDPOINT) {
    console.error("[snapshot] B2 credentials incomplete (B2_BUCKET_NAME / B2_KEY_ID / B2_APPLICATION_KEY / B2_ENDPOINT)");
    process.exitCode = 1;
    return;
  }
  if (!(await which("pg_dump"))) {
    console.error("[snapshot] pg_dump not found in PATH. Install postgresql-client (on Render, add `apt-get update && apt-get install -y postgresql-client` to the build command).");
    process.exitCode = 2;
    return;
  }

  // 同時実行防止 (他プロセスが撮影中なら譲る)。プロセス終了時にロックは解放される。
  let locked = false;
  try {
    const rows = await prisma.$queryRawUnsafe(`SELECT pg_try_advisory_lock(hashtext('xcord:db-snapshot')) AS locked`);
    locked = !!rows?.[0]?.locked;
  } catch (err) {
    console.error(`[snapshot] advisory lock check failed (continuing without lock): ${err instanceof Error ? err.message : String(err)}`);
    locked = true;
  }
  if (!locked) {
    console.log("[snapshot] another snapshot is running; skipping");
    return;
  }

  try {
    // まっさらな DB (復旧マーカー無し かつ Post 0件) は撮らない。
    // 空の DB を「最新スナップショット」にしてしまうと復旧チェーンが壊れる。
    const marker = await prisma.$queryRawUnsafe(`SELECT 1 FROM "XcordRestoreRun" WHERE "id" = 'b2-logical-restore-v1' LIMIT 1`).catch(() => []);
    const postCount = await prisma.$queryRawUnsafe(`SELECT COUNT(*) AS "n" FROM "Post"`).catch(() => [{ n: 0 }]);
    if (!marker.length && Number(postCount?.[0]?.n || 0) === 0) {
      console.log("[snapshot] database looks fresh/unrestored (no marker, 0 posts); refusing to snapshot an empty database");
      return;
    }

    // 直近のスナップショットが新しければ撮り直さない (重複防止)。
    const existing = await listB2Objects(`${PREFIX}/${SNAPSHOT_DIR}/`);
    const manifestKeys = existing.filter(k => k.endsWith(`/${MANIFEST_NAME}`));
    let newestAt = null;
    for (const k of manifestKeys) {
      const t = parseSnapshotDirTime(k);
      if (t && (!newestAt || t > newestAt)) newestAt = t;
    }
    if (newestAt && Date.now() - newestAt.getTime() < MIN_INTERVAL_MS) {
      console.log(`[snapshot] newest snapshot is ${Math.round((Date.now() - newestAt.getTime()) / 60000)}m old (< ${Math.round(MIN_INTERVAL_MS / 60000)}m); skipping`);
      return;
    }

    const snapshotAt = new Date();
    const dirKey = `${PREFIX}/${SNAPSHOT_DIR}/${nowKey(snapshotAt)}`;
    const tmpDump = path.join(os.tmpdir(), `xcord-db-snapshot-${Date.now()}.dump`);
    console.log(`[snapshot] pg_dump started (snapshotAt ${snapshotAt.toISOString()})`);

    // テールリプレイの開始点の目安: ダンプ開始時点の BackupEvent の末尾。
    // 境界の判定は changedAt + 10分マージンで行う (restoreFromB2.js と同じ)。
    let lastEvent = { id: null, changedAt: null };
    try {
      const rows = await prisma.$queryRawUnsafe(`SELECT MAX("id") AS "id", MAX("changedAt") AS "changedAt" FROM "BackupEvent"`);
      if (rows?.[0]) lastEvent = { id: rows[0].id ? String(rows[0].id) : null, changedAt: rows[0].changedAt ? new Date(rows[0].changedAt).toISOString() : null };
    } catch (err) {
      console.error(`[snapshot] last-event query failed (continuing): ${err instanceof Error ? err.message : String(err)}`);
    }
    let tableCount = 0;
    try {
      const rows = await prisma.$queryRawUnsafe(`SELECT COUNT(*) AS "n" FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`);
      tableCount = Number(rows?.[0]?.n || 0);
    } catch { /* ignore */ }

    const started = Date.now();
    const { stdout: pgVersionOut } = await execFileAsync("pg_dump", ["--version"]).catch(() => ({ stdout: "" }));
    await execFileAsync("pg_dump", [
      databaseUrl,
      "--format=custom",
      "--compress=6",
      "--no-owner",
      "--no-privileges",
      // BackupEvent は B2 へ送るための一時キュー。XcordRestore* は復旧の進捗
      // 管理用で、復旧先では restoreFromB2.js が作り直す。データだけ除外し、
      // スキーマはダンプに含める (復旧後にテーブルが存在する状態にする)。
      "--exclude-table-data=BackupEvent",
      "--exclude-table-data=XcordRestoreProgress",
      "--exclude-table-data=XcordRestoreRun",
      "-f", tmpDump,
    ]);
    const dumpBuf = fs.readFileSync(tmpDump);
    const completedAt = new Date();
    const manifest = {
      format: FORMAT,
      snapshotAt: snapshotAt.toISOString(),
      completedAt: completedAt.toISOString(),
      dumpFile: DUMP_NAME,
      dumpBytes: dumpBuf.length,
      dumpSha256: sha256(dumpBuf),
      pgVersion: String(pgVersionOut || "").trim(),
      tables: tableCount,
      lastEventId: lastEvent.id,
      lastEventChangedAt: lastEvent.changedAt,
    };
    const dumpKey = `${dirKey}/${DUMP_NAME}`;
    const manifestKey = `${dirKey}/${MANIFEST_NAME}`;
    await putB2Object(dumpKey, dumpBuf, "application/octet-stream");
    await putB2Object(manifestKey, Buffer.from(JSON.stringify(manifest, null, 2)), "application/json");
    fs.unlinkSync(tmpDump);
    console.log(`[snapshot] uploaded ${dumpKey} (${dumpBuf.length} bytes, sha256 ${manifest.dumpSha256.slice(0, 12)}...) in ${Math.round((Date.now() - started) / 1000)}s`);

    // 世代管理: 最新 KEEP 世代だけ残し、古いディレクトリを削除する。
    try {
      const all = await listB2Objects(`${PREFIX}/${SNAPSHOT_DIR}/`);
      const dirs = new Map();
      for (const k of all) {
        const t = parseSnapshotDirTime(k);
        if (!t) continue;
        const dir = k.slice(0, k.lastIndexOf("/"));
        if (!dirs.has(dir) || t > dirs.get(dir)) dirs.set(dir, t);
      }
      const sorted = [...dirs.entries()].sort((a, b) => b[1] - a[1]);
      const stale = sorted.slice(KEEP);
      let deleted = 0;
      for (const [dir] of stale) {
        for (const k of all.filter(x => x.startsWith(`${dir}/`))) {
          if (await deleteB2Object(k)) deleted++;
        }
      }
      if (deleted) console.log(`[snapshot] pruned ${stale.length} old generation(s), ${deleted} object(s) deleted (keeping ${KEEP})`);
    } catch (err) {
      console.error(`[snapshot] pruning failed (snapshot itself is saved; continuing): ${err instanceof Error ? err.message : String(err)}`);
    }
    console.log(`[snapshot] done: ${manifestKey}`);
  } finally {
    try {
      await prisma.$queryRawUnsafe(`SELECT pg_advisory_unlock(hashtext('xcord:db-snapshot'))`);
    } catch { /* ignore */ }
    await prisma.$disconnect().catch(() => {});
  }
}

main().catch(err => {
  console.error(`[snapshot] failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
  process.exitCode = 1;
});
