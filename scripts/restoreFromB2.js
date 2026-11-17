/*
 * Restore Xcord's logical backup before the app starts.
 *
 * The restore is intentionally opt-in: XCORD_AUTO_RESTORE=true.
 * It restores the newest per-table snapshot, then replays newer change events.
 * A marker table makes the operation idempotent across Render restarts.
 * 2026-11-18: イベントリプレイは**新しいものから**処理し、処理済みの境目を
 * 進捗テーブルに記録する (再開可能)。B2 の無料枠 (Class B 2,500件/日) では
 * 全イベント (約3,600件) を1回で落とし切れず、古い順だと新しい投稿に
 * 決して届かないため。新しい順なら、上限に当たっても最新の投稿から戻り、
 * 翌日は続きから再開して収束する。
 */
const crypto = require("crypto");
const { gunzipSync } = require("zlib");
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();
const BUCKET = process.env.B2_BUCKET_NAME;
const ACCESS_KEY = process.env.B2_KEY_ID;
const SECRET_KEY = process.env.B2_APPLICATION_KEY;
const ENDPOINT = String(process.env.B2_ENDPOINT || "").replace(/\/+$/, "");
const REGION = process.env.B2_REGION || "us-west-004";
const PREFIX = String(process.env.B2_BACKUP_PREFIX || "xcord").replace(/^\/+|\/+$/g, "");
const MARKER_TABLE = "XcordRestoreRun";
const PROGRESS_TABLE = "XcordRestoreProgress";
const PROGRESS_ROW_ID = "events";

function enabled() {
  return process.env.XCORD_AUTO_RESTORE === "true" && BUCKET && ACCESS_KEY && SECRET_KEY && ENDPOINT;
}
function hmac(key, data) { return crypto.createHmac("sha256", key).update(data).digest(); }
function sha256(data) { return crypto.createHash("sha256").update(data).digest("hex"); }
function enc(value, slash = true) {
  return encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%2F/gi, slash ? "%2F" : "/");
}
function canonicalQuery(url) {
  return [...url.searchParams.entries()]
    .map(([key, value]) => [enc(key), enc(value)])
    .sort(([ak, av], [bk, bv]) => ak.localeCompare(bk) || av.localeCompare(bv))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
}
function signedRequest(method, url, body = undefined, contentType = undefined) {
  const u = new URL(url);
  const payloadHash = sha256(body || Buffer.alloc(0));
  const amzDate = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const dateStamp = amzDate.slice(0, 8);
  const headers = { host: u.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  if (contentType) headers["content-type"] = contentType;
  const signedHeaders = Object.keys(headers).sort().join(";");
  const canonicalHeaders = Object.keys(headers).sort().map(k => `${k}:${String(headers[k]).trim().replace(/\\s+/g, " ")}\n`).join("");
  // SigV4 requires an RFC3986-encoded, byte-sorted canonical query string.
  // URLSearchParams.toString() uses application/x-www-form-urlencoded rules
  // and produces a different signature for the B2 ListObjects request.
  const canonicalRequest = [method, u.pathname || "/", canonicalQuery(u), canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${REGION}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\n");
  const signing = hmac(hmac(hmac(hmac(`AWS4${SECRET_KEY}`, dateStamp), REGION), "s3"), "aws4_request");
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${ACCESS_KEY}/${scope}, SignedHeaders=${signedHeaders}, Signature=${crypto.createHmac("sha256", signing).update(stringToSign).digest("hex")}`;
  return { headers, body };
}
function objectUrl(key) { return `${ENDPOINT}/${enc(BUCKET)}/${key.split("/").map(p => enc(p)).join("/")}`; }

async function listObjects() {
  const out = [];
  let token = "";
  do {
    const u = new URL(`${ENDPOINT}/${enc(BUCKET)}`);
    u.searchParams.set("list-type", "2");
    u.searchParams.set("prefix", `${PREFIX}/`);
    u.searchParams.set("max-keys", "1000");
    if (token) u.searchParams.set("continuation-token", token);
    const req = signedRequest("GET", u.toString());
    const res = await fetch(u, req);
    if (!res.ok) throw new Error(`B2 list failed: HTTP ${res.status}`);
    const xml = await res.text();
    for (const m of xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) out.push(m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"));
    const next = xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/);
    token = next ? next[1] : "";
  } while (token);
  return out;
}
async function downloadJsonlGz(key) {
  const u = objectUrl(key);
  const req = signedRequest("GET", u);
  const res = await fetch(u, req);
  if (!res.ok) throw new Error(`B2 download failed for ${key}: HTTP ${res.status}`);
  const text = gunzipSync(Buffer.from(await res.arrayBuffer())).toString("utf8");
  const lines = text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  return { header: lines[0], rows: lines.slice(1) };
}
function quoteIdent(value) { return `"${String(value).replace(/"/g, '""')}"`; }
function tableNameFromSnapshot(key) { return key.slice(key.lastIndexOf("/") + 1).replace(/\.jsonl\.gz$/, ""); }
function tableNameFromEvent(row) { return row.tableName; }

async function getPrimaryKey(table) {
  const rows = await prisma.$queryRawUnsafe(`
    SELECT kcu.column_name AS name
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
    WHERE tc.table_schema = 'public' AND tc.table_name = $1 AND tc.constraint_type = 'PRIMARY KEY'
    ORDER BY kcu.ordinal_position`, table);
  return rows.map(r => r.name);
}
async function restoreRow(table, row, pk) {
  if (!pk.length || !row || typeof row !== "object") return;
  const tableSql = quoteIdent(table);
  const excluded = Object.keys(row).filter(k => !pk.includes(k)).map(k => `${quoteIdent(k)} = EXCLUDED.${quoteIdent(k)}`).join(", ");
  const conflictTarget = pk.map(quoteIdent).join(", ");
  const sql = `INSERT INTO ${tableSql} SELECT * FROM jsonb_populate_record(NULL::${tableSql}, $1::jsonb) ON CONFLICT (${conflictTarget}) DO ${excluded ? `UPDATE SET ${excluded}` : "NOTHING"}`;
  await prisma.$executeRawUnsafe(sql, JSON.stringify(row));
}
async function deleteRow(table, row, pk) {
  if (!pk.length || !row || typeof row !== "object") return;
  const where = pk.map((k, i) => `${quoteIdent(k)} = $${i + 1}`).join(" AND ");
  const values = pk.map(k => row[k]);
  await prisma.$executeRawUnsafe(`DELETE FROM ${quoteIdent(table)} WHERE ${where}`, ...values);
}
async function restoreServerChannelLinks(serverRows) {
  for (const row of serverRows) {
    if (!row?.id) continue;
    const channelIds = [row.welcomeChannelId, row.aiChannelId].filter(Boolean);
    const found = channelIds.length
      ? await prisma.$queryRawUnsafe(`SELECT "id" FROM "Channel" WHERE "id" = ANY($1::text[])`, channelIds)
      : [];
    const available = new Set(found.map(item => item.id));
    const welcomeChannelId = row.welcomeChannelId && available.has(row.welcomeChannelId) ? row.welcomeChannelId : null;
    const aiChannelId = row.aiChannelId && available.has(row.aiChannelId) ? row.aiChannelId : null;
    await prisma.$executeRawUnsafe(
      `UPDATE "Server" SET "welcomeChannelId" = $1, "aiChannelId" = $2 WHERE "id" = $3`,
      welcomeChannelId,
      aiChannelId,
      row.id,
    );
  }
}
function isForeignKeyError(error) {
  return error?.meta?.code === "23503" || String(error?.message || "").includes("violates foreign key constraint");
}

async function main() {
  if (!enabled()) {
    if (process.env.XCORD_AUTO_RESTORE === "true") console.log("[restore] enabled but B2 credentials are incomplete; skipping");
    return;
  }
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS ${quoteIdent(MARKER_TABLE)} ("id" TEXT PRIMARY KEY, "completedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  // 進捗テーブル: イベントリプレイの境目 (処理済みのうち最も古いファイルのキー)。
  // 新しい順に処理するため、境目より新しいファイルは処理済み、古いものが残り。
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS ${quoteIdent(PROGRESS_TABLE)} ("id" TEXT PRIMARY KEY, "lastEventKey" TEXT NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  const marker = await prisma.$queryRawUnsafe(`SELECT 1 FROM ${quoteIdent(MARKER_TABLE)} WHERE "id" = 'b2-logical-restore-v1' LIMIT 1`);
  if (marker.length) {
    console.log("[restore] already completed; skipping");
    return;
  }
  const keys = await listObjects();
  const snapshotKeys = keys.filter(k => k.includes(`/${"snapshots"}/`) && k.endsWith(".jsonl.gz"));
  const eventKeys = keys.filter(k => k.includes(`/${"events"}/`) && k.endsWith(".jsonl.gz")).sort();
  if (!snapshotKeys.length) throw new Error("No snapshot objects found in the configured B2 prefix");

  const latest = new Map();
  for (const key of snapshotKeys) {
    const table = tableNameFromSnapshot(key);
    if (!latest.has(table) || key > latest.get(table)) latest.set(table, key);
  }
  const snapshotAt = new Map();
  const pkCache = new Map();
  const snapshotTasks = [];
  let serverRowsForLinks = [];
  for (const [table, key] of latest) {
    if (table === MARKER_TABLE || table === "_prisma_migrations" || table === "BackupEvent") continue;
    const pack = await downloadJsonlGz(key);
    snapshotAt.set(table, new Date(pack.header.createdAt));
    const pk = await getPrimaryKey(table);
    pkCache.set(table, pk);
    if (table === "Server") {
      serverRowsForLinks = pack.rows.map(row => ({ ...row }));
      snapshotTasks.push({
        table,
        pk,
        rows: pack.rows.map(row => ({ ...row, welcomeChannelId: null, aiChannelId: null })),
      });
    } else {
      snapshotTasks.push({ table, pk, rows: pack.rows });
    }
  }
  let pending = snapshotTasks;
  for (let pass = 1; pending.length && pass <= pending.length + 2; pass++) {
    const deferred = [];
    let restoredTables = 0;
    for (const task of pending) {
      try {
        for (const row of task.rows) await restoreRow(task.table, row, task.pk);
        console.log(`[restore] snapshot restored: ${task.table} (${task.rows.length} rows)`);
        restoredTables++;
      } catch (error) {
        if (isForeignKeyError(error)) deferred.push(task);
        else throw error;
      }
    }
    if (!deferred.length) break;
    if (!restoredTables && deferred.length === pending.length) {
      throw new Error(`Unable to resolve foreign-key dependencies for: ${deferred.map(t => t.table).join(", ")}`);
    }
    pending = deferred;
  }

  await restoreServerChannelLinks(serverRowsForLinks);

  // イベントリプレイは新しいものから。進捗テーブルに境目があれば、
  // それより新しいファイルは処理済みなので飛ばし、続きから再開する。
  // (ファイルのダウンロードは1ファイル単位で成功か失敗かなので、
  // 境目の更新はファイルの全イベント適用後に行う。)
  let frontier = null;
  try {
    const rows = await prisma.$queryRawUnsafe(
      `SELECT "lastEventKey" FROM ${quoteIdent(PROGRESS_TABLE)} WHERE "id" = '${PROGRESS_ROW_ID}' LIMIT 1`
    );
    frontier = rows?.[0]?.lastEventKey || null;
  } catch (err) {
    console.error(`[restore] progress read failed (continuing without resume): ${err instanceof Error ? err.message : String(err)}`);
  }
  // eventKeys は昇順 (古い→新しい)。新しい順に並べ替え、境目より古いものだけ残す。
  // (境目そのものは処理済みなので含めない。境目はファイルの全イベント適用後に
  // 記録されるため、境目より古いファイルは未処理なのが保証される。)
  const pendingKeys = eventKeys
    .filter((k) => !frontier || k < frontier)
    .sort()
    .reverse();
  console.log(`[restore] replaying ${pendingKeys.length} of ${eventKeys.length} event files, newest first${frontier ? ` (resuming after ${frontier})` : ""}`);
  const seen = new Set();
  let filesDone = 0;
  for (const key of pendingKeys) {
    const pack = await downloadJsonlGz(key);
    for (const event of pack.rows.sort((a, b) => String(a.changedAt).localeCompare(String(b.changedAt)))) {
      if (!event.id || seen.has(String(event.id))) continue;
      seen.add(String(event.id));
      const table = tableNameFromEvent(event);
      if (table === MARKER_TABLE || table === "_prisma_migrations" || table === "BackupEvent") continue;
      const at = snapshotAt.get(table);
      if (at && new Date(event.changedAt) <= at) continue;
      const pk = pkCache.get(table) || await getPrimaryKey(table);
      pkCache.set(table, pk);
      if (event.operation === "DELETE") await deleteRow(table, event.oldData, pk);
      else await restoreRow(table, event.rowData, pk);
    }
    // このファイルは完了。境目をこのキーまで進める (次回はここから再開)。
    try {
      await prisma.$executeRawUnsafe(
        `INSERT INTO ${quoteIdent(PROGRESS_TABLE)} ("id", "lastEventKey") VALUES ('${PROGRESS_ROW_ID}', $1) ON CONFLICT ("id") DO UPDATE SET "lastEventKey" = EXCLUDED."lastEventKey", "updatedAt" = CURRENT_TIMESTAMP`,
        key
      );
    } catch (err) {
      console.error(`[restore] progress write failed (continuing): ${err instanceof Error ? err.message : String(err)}`);
    }
    filesDone++;
    if (filesDone % 100 === 0) console.log(`[restore] events progress: ${filesDone}/${pendingKeys.length} files`);
  }
  await prisma.$executeRawUnsafe(`INSERT INTO ${quoteIdent(MARKER_TABLE)} ("id") VALUES ('b2-logical-restore-v1') ON CONFLICT ("id") DO NOTHING`);
  console.log(`[restore] completed: ${latest.size} tables, ${seen.size} events scanned`);
}

// P0-8: 復元に失敗してもサーバーは起動する。従来は process.exitCode = 1 で
// start チェーン全体が止まり、B2 の一時的な障害でサイト自体が上がらなかった。
// 失敗はログに残し、終了コードは 0 にする (package.json の start でも
// `|| echo ...` で継続するよう二重に保証している)。
main().catch(err => { console.error(`[restore] failed: ${err instanceof Error ? err.stack || err.message : String(err)}`); console.error("[restore] continuing without B2 restore; server will start with the current database state"); process.exitCode = 0; }).finally(() => prisma.$disconnect());
