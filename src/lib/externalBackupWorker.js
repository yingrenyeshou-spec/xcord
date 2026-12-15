/*
 * XCORD external backup worker (Render Web Service side).
 *
 * PostgreSQL triggers record every INSERT/UPDATE/DELETE in BackupEvent.
 * This worker continuously uploads those events to a private Backblaze B2
 * bucket and periodically takes a table-by-table baseline snapshot.
 *
 * No GitHub Actions or separate scheduler is required.
 */
const crypto = require("crypto");
const { gzipSync } = require("zlib");
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();
const POLL_MS = Math.max(2000, Number(process.env.B2_BACKUP_POLL_MS || 5000));
const SNAPSHOT_MS = Math.max(60000, Number(process.env.B2_BACKUP_SNAPSHOT_MS || 10 * 60 * 1000));
const BATCH_SIZE = Math.max(1, Math.min(1000, Number(process.env.B2_BACKUP_BATCH_SIZE || 250)));
// DB側のBackupEventは「外部B2へ未送信の一時キュー」として使う。
// B2への保存に成功したイベントを長期間DBに残す必要はないので、自動削除する。
const EVENT_RETENTION_MS = Math.max(10 * 60 * 1000, Number(process.env.B2_BACKUP_EVENT_RETENTION_MS || 60 * 60 * 1000));
const CLEANUP_INTERVAL_MS = Math.max(60 * 1000, Number(process.env.B2_BACKUP_CLEANUP_MS || 10 * 60 * 1000));
const PREFIX = (process.env.B2_BACKUP_PREFIX || "xcord").replace(/^\/+|\/+$/g, "");
const BUCKET = process.env.B2_BUCKET_NAME;
const ACCESS_KEY = process.env.B2_KEY_ID;
const SECRET_KEY = process.env.B2_APPLICATION_KEY;
const ENDPOINT = (process.env.B2_ENDPOINT || "").replace(/\/+$/, "");

let running = false;
const WORKER_LEASE_KEY = "xcord:b2-backup-worker";
const WORKER_ID = `${process.pid}:${crypto.randomUUID()}`;
const WORKER_LEASE_TTL_SECONDS = 300;
const WORKER_HEARTBEAT_MS = 30_000;
let lastSnapshotAt = 0;
let lastCleanupAt = 0;
let lastMetricsAt = 0;

function enabled() {
  return !!(BUCKET && ACCESS_KEY && SECRET_KEY && ENDPOINT);
}

function hmac(key, data) {
  return crypto.createHmac("sha256", key).update(data).digest();
}

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function awsEncode(value, encodeSlash = true) {
  return encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%2F/gi, encodeSlash ? "%2F" : "/");
}

function objectPath(key) {
  return "/" + key.split("/").map(part => awsEncode(part, true)).join("/");
}

async function putB2Object(key, body, contentType = "application/octet-stream") {
  const endpoint = ENDPOINT.replace(/\/+$/, "");
  const url = new URL(`${endpoint}/${awsEncode(BUCKET, true)}/${objectPath(key).slice(1)}`);
  const host = url.host;
  const amzDate = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const dateStamp = amzDate.slice(0, 8);
  const region = process.env.B2_REGION || (() => {
    const match = ENDPOINT.match(/https?:\/\/s3\.([^.]+)\.backblazeb2\.com/i);
    return match ? match[1] : "";
  })();
  if (!region) throw new Error("B2_REGION is required (for example us-west-004)");
  const service = "s3";
  const payloadHash = sha256(body);
  const headers = {
    host,
    "content-type": contentType,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  const signedHeaders = Object.keys(headers).sort().join(";");
  const canonicalHeaders = Object.keys(headers).sort().map(k => `${k}:${String(headers[k]).trim().replace(/\\s+/g, " ")}\n`).join("");
  const canonicalRequest = ["PUT", objectPath(`${BUCKET}/${key}`), "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256(canonicalRequest)].join("\n");
  const kDate = hmac(`AWS4${SECRET_KEY}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${ACCESS_KEY}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const response = await fetch(url, { method: "PUT", headers, body });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`B2 PUT ${response.status}: ${text.slice(0, 500)}`);
  }
}

function b2Region() {
  return process.env.B2_REGION || (() => {
    const match = ENDPOINT.match(/https?:\/\/s3\.([^.]+)\.backblazeb2\.com/i);
    return match ? match[1] : "";
  })();
}

// headers には host / x-amz-content-sha256 / x-amz-date を入れて呼ぶこと。
// 署名には headers の x-amz-date を使う (生成し直すと署名とヘッダーがずれる)。
function signS3Request(method, pathWithQuery, headers, payloadHash) {
  const region = b2Region();
  if (!region) throw new Error("B2_REGION is required (for example us-west-004)");
  const amzDate = String(headers["x-amz-date"] || "");
  if (!/^\d{8}T\d{6}Z$/.test(amzDate)) throw new Error("signS3Request requires headers['x-amz-date'] in YYYYMMDDTHHMMSSZ form");
  const dateStamp = amzDate.slice(0, 8);
  const signedHeaders = Object.keys(headers).sort().join(";");
  const canonicalHeaders = Object.keys(headers).sort().map(k => `${k}:${String(headers[k]).trim().replace(/\s+/g, " ")}\n`).join("");
  const canonicalRequest = [method, pathWithQuery.split("?")[0], pathWithQuery.includes("?") ? pathWithQuery.split("?")[1] : "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256(canonicalRequest)].join("\n");
  const kDate = hmac(`AWS4${SECRET_KEY}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${ACCESS_KEY}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return headers;
}

// prefix 配下の全オブジェクトキーを列挙する (ページネーション対応)。
// scripts/takeDbSnapshot.js の世代管理 (古いスナップショットの削除) で使う。
async function listB2Objects(prefix, maxKeys = 1000) {
  const endpoint = ENDPOINT.replace(/\/+$/, "");
  const out = [];
  let token = "";
  do {
    const params = new URLSearchParams({ "list-type": "2", prefix, "max-keys": String(maxKeys) });
    if (token) params.set("continuation-token", token);
    const query = [...params.entries()]
      .map(([k, v]) => [awsEncode(k), awsEncode(v)])
      .sort(([ak, av], [bk, bv]) => ak.localeCompare(bk) || av.localeCompare(bv))
      .map(([k, v]) => `${k}=${v}`)
      .join("&");
    const url = new URL(`${endpoint}/${awsEncode(BUCKET, true)}?${query}`);
    const amzDate = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
    const payloadHash = sha256(Buffer.alloc(0));
    const headers = signS3Request("GET", `/${awsEncode(BUCKET, true)}?${query}`, { host: url.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate }, payloadHash);
    const response = await fetch(url, { method: "GET", headers });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`B2 list failed: HTTP ${response.status} ${text.slice(0, 200)}`);
    }
    const xml = await response.text();
    for (const m of xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) out.push(m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"));
    const next = xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/);
    token = next ? next[1] : "";
  } while (token);
  return out;
}

// B2 オブジェクトを1件削除する。存在しなければ false を返す。
async function deleteB2Object(key) {
  const endpoint = ENDPOINT.replace(/\/+$/, "");
  const url = new URL(`${endpoint}/${awsEncode(BUCKET, true)}${objectPath(key)}`);
  const amzDate = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const headers = { host: url.host, "x-amz-content-sha256": sha256(Buffer.alloc(0)), "x-amz-date": amzDate };
  signS3Request("DELETE", objectPath(`${BUCKET}/${key}`), headers, sha256(Buffer.alloc(0)));
  const response = await fetch(url, { method: "DELETE", headers });
  if (response.status === 404) return false;
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`B2 DELETE ${response.status}: ${text.slice(0, 200)}`);
  }
  return true;
}

function nowKey() {
  const d = new Date();
  const iso = d.toISOString().replace(/[:.]/g, "-");
  return iso.replace(/Z$/, "Z");
}

async function uploadPendingEvents() {
  const events = await prisma.backupEvent.findMany({
    where: { uploadedAt: null },
    orderBy: { id: "asc" },
    take: BATCH_SIZE,
  });
  if (!events.length) return 0;

  const payload = events.map(e => JSON.stringify({
    id: e.id.toString(),
    tableName: e.tableName,
    operation: e.operation,
    rowData: e.rowData,
    oldData: e.oldData,
    changedAt: e.changedAt.toISOString(),
  })).join("\n") + "\n";
  const key = `${PREFIX}/events/${nowKey()}-${events[0].id.toString()}-${events[events.length - 1].id.toString()}.jsonl.gz`;
  await putB2Object(key, gzipSync(Buffer.from(payload)), "application/gzip");

  await prisma.backupEvent.updateMany({
    where: { id: { in: events.map(e => e.id) } },
    data: { uploadedAt: new Date(), uploadKey: key },
  });
  return events.length;
}

async function cleanupUploadedEvents(force = false) {
  if (!force && Date.now() - lastCleanupAt < CLEANUP_INTERVAL_MS) return 0;
  const cutoff = new Date(Date.now() - EVENT_RETENTION_MS);
  const result = await prisma.backupEvent.deleteMany({
    where: { uploadedAt: { not: null, lt: cutoff } },
  });
  lastCleanupAt = Date.now();
  if (result.count) console.log(`[backup] cleaned ${result.count} uploaded change events from local queue`);
  return result.count;
}

async function logBackupQueueMetrics() {
  if (Date.now() - lastMetricsAt < CLEANUP_INTERVAL_MS) return;
  lastMetricsAt = Date.now();
  try {
    const [pendingCount, oldestPending, latestUploaded] = await Promise.all([
      prisma.backupEvent.count({ where: { uploadedAt: null } }),
      prisma.backupEvent.findFirst({ where: { uploadedAt: null }, orderBy: { changedAt: "asc" }, select: { changedAt: true } }),
      prisma.backupEvent.findFirst({ where: { uploadedAt: { not: null } }, orderBy: { uploadedAt: "desc" }, select: { uploadedAt: true } }),
    ]);
    const oldestAgeSeconds = oldestPending ? Math.max(0, Math.floor((Date.now() - oldestPending.changedAt.getTime()) / 1000)) : 0;
    console.info(`[backup] queue metrics pending=${pendingCount} oldestPendingAgeSeconds=${oldestAgeSeconds} lastSuccessfulUploadAt=${latestUploaded?.uploadedAt?.toISOString() ?? "never"}`);
  } catch (err) {
    console.warn(`[backup] queue metrics unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function ensureBackupInfrastructure() {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "BackupEvent" (
      "id" BIGSERIAL NOT NULL,
      "tableName" TEXT NOT NULL,
      "operation" TEXT NOT NULL,
      "rowData" JSONB,
      "oldData" JSONB,
      "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "uploadedAt" TIMESTAMP(3),
      "uploadKey" TEXT,
      CONSTRAINT "BackupEvent_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "BackupEvent_uploadedAt_id_idx" ON "BackupEvent"("uploadedAt", "id")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "BackupEvent_changedAt_idx" ON "BackupEvent"("changedAt")`);
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION xcord_backup_capture_change()
    RETURNS TRIGGER
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        INSERT INTO "BackupEvent" ("tableName", "operation", "rowData")
        VALUES (TG_TABLE_NAME, TG_OP, to_jsonb(NEW));
        RETURN NEW;
      ELSIF TG_OP = 'UPDATE' THEN
        INSERT INTO "BackupEvent" ("tableName", "operation", "rowData", "oldData")
        VALUES (TG_TABLE_NAME, TG_OP, to_jsonb(NEW), to_jsonb(OLD));
        RETURN NEW;
      ELSIF TG_OP = 'DELETE' THEN
        INSERT INTO "BackupEvent" ("tableName", "operation", "oldData")
        VALUES (TG_TABLE_NAME, TG_OP, to_jsonb(OLD));
        RETURN OLD;
      END IF;
      RETURN NULL;
    END;
    $$;
  `);
  await prisma.$executeRawUnsafe(`
    DO $$
    DECLARE r RECORD;
    BEGIN
      FOR r IN
        SELECT c.relname AS tablename
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind = 'r'
          AND c.relname NOT IN ('BackupEvent', 'BackupWorkerLease', '_prisma_migrations')
      LOOP
        IF NOT EXISTS (
          SELECT 1 FROM pg_trigger tr
          WHERE tr.tgrelid = format('%I.%I', 'public', r.tablename)::regclass
            AND tr.tgname = 'xcord_backup_capture'
            AND NOT tr.tgisinternal
        ) THEN
          EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I.%I FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change()', 'xcord_backup_capture', 'public', r.tablename);
        END IF;
      END LOOP;
    END;
    $$;
  `);
}

async function snapshotTable(tableName) {
  // A plain SELECT plus a timestamp is not a safe snapshot boundary: a write
  // can commit after the SELECT but carry an earlier transaction timestamp,
  // causing restoreFromB2.js to discard its change event as "already in snapshot".
  // SHARE blocks INSERT/UPDATE/DELETE while still allowing ordinary readers.
  // Waiting for this lock also waits for earlier writers to commit, so the
  // SELECT and createdAt form a reliable per-table replay boundary.
  const safeTable = String(tableName).replace(/"/g, '""');
  const snapshotStartedAt = Date.now();
  const snapshot = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`LOCK TABLE "public"."${safeTable}" IN SHARE MODE`);
    const lockAcquiredAt = Date.now();
    const rows = await tx.$queryRawUnsafe(`SELECT row_to_json(t) AS row FROM "public"."${safeTable}" t`);
    return {
      rows,
      createdAt: new Date().toISOString(),
      lockWaitMs: lockAcquiredAt - snapshotStartedAt,
      tableReadMs: Date.now() - lockAcquiredAt,
    };
  }, { timeout: 120000, maxWait: 30000 });
  const header = JSON.stringify({ format: "xcord-table-snapshot-v1", tableName, createdAt: snapshot.createdAt }) + "\n";
  const body = header + snapshot.rows.map(r => JSON.stringify(r.row)).join("\n") + (snapshot.rows.length ? "\n" : "");
  const safeName = String(tableName).replace(/[^a-zA-Z0-9_-]/g, "_");
  const key = `${PREFIX}/snapshots/${new Date().toISOString().replace(/[:.]/g, "-")}/${safeName}.jsonl.gz`;
  const uploadStartedAt = Date.now();
  await putB2Object(key, gzipSync(Buffer.from(body)), "application/gzip");
  console.info(`[backup] table snapshot metrics table=${safeName} rows=${snapshot.rows.length} lockWaitMs=${snapshot.lockWaitMs} tableReadMs=${snapshot.tableReadMs} uploadMs=${Date.now() - uploadStartedAt}`);
}

async function takeBaselineSnapshot() {
  const tables = await prisma.$queryRawUnsafe(`
    SELECT table_name AS "tableName"
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_type = 'BASE TABLE'
      AND table_name NOT IN ('_prisma_migrations', 'BackupEvent', 'BackupWorkerLease')
    ORDER BY table_name
  `);
  for (const t of tables) {
    await snapshotTable(t.tableName);
  }
  lastSnapshotAt = Date.now();
  console.log(`[backup] baseline snapshot uploaded (${tables.length} tables)`);
}

async function ensureWorkerLeaseTable() {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "BackupWorkerLease" (
      "key" TEXT PRIMARY KEY,
      "ownerId" TEXT NOT NULL,
      "leaseUntil" TIMESTAMPTZ NOT NULL,
      "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function acquireWorkerLease() {
  const rows = await prisma.$queryRawUnsafe(
    `INSERT INTO "BackupWorkerLease" ("key", "ownerId", "leaseUntil", "updatedAt")
     VALUES ($1, $2, NOW() + ($3::int * INTERVAL '1 second'), NOW())
     ON CONFLICT ("key") DO UPDATE
       SET "ownerId" = EXCLUDED."ownerId",
           "leaseUntil" = EXCLUDED."leaseUntil",
           "updatedAt" = NOW()
       WHERE "BackupWorkerLease"."leaseUntil" < NOW()
          OR "BackupWorkerLease"."ownerId" = EXCLUDED."ownerId"
     RETURNING "ownerId"`,
    WORKER_LEASE_KEY, WORKER_ID, WORKER_LEASE_TTL_SECONDS
  );
  return rows.length > 0;
}

async function renewWorkerLease() {
  await prisma.$executeRawUnsafe(
    `UPDATE "BackupWorkerLease"
     SET "leaseUntil" = NOW() + ($3::int * INTERVAL '1 second'), "updatedAt" = NOW()
     WHERE "key" = $1 AND "ownerId" = $2`,
    WORKER_LEASE_KEY, WORKER_ID, WORKER_LEASE_TTL_SECONDS
  );
}

async function releaseWorkerLease() {
  await prisma.$executeRawUnsafe(
    `DELETE FROM "BackupWorkerLease" WHERE "key" = $1 AND "ownerId" = $2`,
    WORKER_LEASE_KEY, WORKER_ID
  );
}

async function loop() {
  if (running || !enabled()) return;
  running = true;
  let ownsLease = false;
  let heartbeat = null;
  try {
    await ensureWorkerLeaseTable();
    ownsLease = await acquireWorkerLease();
    if (!ownsLease) return;

    // A renewable DB lease avoids pinning a connection in a long transaction.
    heartbeat = setInterval(() => {
      void renewWorkerLease().catch((err) => {
        console.error(`[backup] worker lease renewal failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, WORKER_HEARTBEAT_MS);
    if (typeof heartbeat.unref === "function") heartbeat.unref();

    if (!lastSnapshotAt) {
      await ensureBackupInfrastructure();
      try {
        await takeBaselineSnapshot();
      } catch (err) {
        console.error(`[backup] baseline snapshot failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const uploaded = await uploadPendingEvents();
    if (uploaded) console.log(`[backup] uploaded ${uploaded} database change events to B2`);
    await cleanupUploadedEvents();
    await logBackupQueueMetrics();

    if (Date.now() - lastSnapshotAt >= SNAPSHOT_MS) {
      try {
        await ensureBackupInfrastructure();
        await takeBaselineSnapshot();
      } catch (err) {
        console.error(`[backup] periodic snapshot failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } catch (err) {
    console.error(`[backup] worker failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    if (ownsLease) {
      try { await releaseWorkerLease(); }
      catch (err) { console.error(`[backup] worker lease release failed: ${err instanceof Error ? err.message : String(err)}`); }
    }
    running = false;
  }
}

function startExternalBackupWorker() {
  if (!enabled()) {
    console.log("[backup] Backblaze B2 backup disabled (set B2_BUCKET_NAME, B2_ENDPOINT, B2_REGION, B2_KEY_ID, B2_APPLICATION_KEY)");
    return;
  }
  console.log(`[backup] Backblaze B2 backup enabled; change polling every ${POLL_MS}ms, snapshots every ${SNAPSHOT_MS}ms`);
  loop().catch(() => {});
  const timer = setInterval(() => loop().catch(() => {}), POLL_MS);
  if (typeof timer.unref === "function") timer.unref();
}

module.exports = { startExternalBackupWorker, putB2Object, listB2Objects, deleteB2Object };
