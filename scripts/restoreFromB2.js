/*
 * Restore Xcord's logical backup before the app starts.
 *
 * The restore is intentionally opt-in: XCORD_AUTO_RESTORE=true.
 * It restores the newest per-table snapshot, then replays newer change events.
 * A marker table makes the operation idempotent across Render restarts.
 * 2026-11-18: イベントリプレイは**新しいものから**処理していた (B2 の無料枠
 * Class B 2,500件/日では全イベント約3,600件を1回で落とし切れず、古い順だと
 * 新しい投稿に決して届かないため)。しかし新しい順のまま盲目的に上書きすると、
 * 複数ファイルにまたがる更新で最終状態が古い内容に戻り、削除した投稿が復活する
 * (2026-11-20 隔離DBテストで再現)。そのため 2026-11-20 から**古い順
 * (時系列順) に再生する**。予算切れで止まっても境目から再開し、完了マーカーが
 * 付くのは全ファイル処理後だけなので、最終状態は時系列再生と一致する。
 * 途中のDBは「古い分まで正しい」状態になる (新しい投稿の復旧は翌日以降に回る)。
 * 2026-11-19: 復旧が収束しなかった原因への対策。
 *  (a) スナップショット汚染: 新DBのワーカーも同じ prefix にスナップショットを
 *      書き続けるため、「最新スナップショット」は新DB(空)のものになってしまい、
 *      旧DBのデータが種にならない。cutoff より新しいスナップショットは使わない。
 *      さらに snapshotAt がライブ時刻だと全イベントが skip されてしまう問題も
 *      これで直る。cutoff は 2026-11-20 から自動導出する: _prisma_migrations の
 *      最初の適用時刻 (≒このDBの作成時刻) の1分前。新DBのワーカーはその時刻より
 *      前にスナップショットを書けないため、旧DBのものだけが選ばれる。
 *      B2_RESTORE_SNAPSHOT_CUTOFF を指定すればそちらが優先される。
 *  (b) リトライループの浪費: 60秒ごとの再試行が毎回リスト+全スナップショット
 *      再DL+全行再投入し、その日の無料枠を食い潰していた。スナップショットは
 *      指紋(XcordRestoreProgress の 'snapshots' 行)が一致すればスキップし、
 *      Class B の使用量を日次で記録して予算(既定2,000件)で止まる。
 *      予算切れは正常終了(マーカーは付けない)で、翌日続きから再開する。
 *  (c) メモリ: 全テーブルの行をメモリに溜めてから投入していたのをやめ、
 *      1テーブルずつ DL→投入する。外部キーで弾かれた表は次パスで再DLする。
 *  (d) 進捗の後退: スナップショットの基準時刻が後退した場合(旧コードからの
 *      移行を含む)はイベントの境目(frontier)をリセットし、全ファイルを
 *      見直す。適用は冪等(upsert)のため再処理は安全。
 *  (e) XcordRestoreProgress 自体はスナップショット/イベントの対象外にする。
 *      (復旧中の進捗を上書きしてしまうため)
 */
const crypto = require("crypto");
const { gunzipSync } = require("zlib");
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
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
const SNAPSHOT_ROW_ID = "snapshots";
const DB_SNAPSHOT_ROW_ID = "db-snapshot";
// DB 全体スナップショット (scripts/takeDbSnapshot.js が pg_dump で取得)。
// キー形式: <PREFIX>/db-snapshots/<snapshotAt の nowKey 形式>/manifest.json
//           <PREFIX>/db-snapshots/<snapshotAt の nowKey 形式>/db.dump
const DB_SNAPSHOT_DIR = "db-snapshots";
const DB_SNAPSHOT_MANIFEST = "manifest.json";
const DB_SNAPSHOT_DUMP = "db.dump";
const DB_SNAPSHOT_FORMAT = "xcord-db-snapshot-v1";
// イベントファイルのキー時刻とイベントの changedAt の時計ずれ吸収用。
// キー時刻がこのマージンより古いファイルは、中身をダウンロードせずに飛ばす。
// (ワーカーは changedAt がキー時刻以前のイベントだけを詰めるため、
//  キー時刻が境目より 1時間以上古ければ中身は全て境目以前だと分かる。
//  念のため per-event の changedAt 判定も残してある。)
const EVENT_KEY_TIME_MARGIN_MS = 60 * 60 * 1000;
// pg_restore / migrate deploy のタイムアウト (10分)。
const RESTORE_CMD_TIMEOUT_MS = 10 * 60 * 1000;
const BUDGET_ROW_PREFIX = "budget-";
// B2 無料枠は Class B 2,500件/日。復旧は1日あたり既定2,000件までに抑え、
// 残り500件は手動確認やワーカーの読み取り用に残す。
const DAILY_CLASS_B_BUDGET = Math.max(100, Number(process.env.B2_RESTORE_CLASS_B_BUDGET || 2000));
// ダウンロード帯域の無料枠は 1GB/日。800MBで止める(安全マージン)。
const DAILY_BYTES_BUDGET = Math.max(1024 * 1024, Number(process.env.B2_RESTORE_BYTES_BUDGET || 800 * 1024 * 1024));
// スナップショット選択の境目。これより新しいスナップショットは新DBのワーカーが
// 書いたものなので使わない。既定は自動導出 (getSnapshotCutoff)。
// 最終手段の固定値は 2026-11-18 のDB切替直前 (2026-11-17T17:55Z)。
const SNAPSHOT_CUTOFF_FALLBACK = new Date("2026-11-17T17:55:00.000Z");
let SNAPSHOT_CUTOFF = SNAPSHOT_CUTOFF_FALLBACK;
// 境目の決定: 環境変数 > _prisma_migrations 最初の適用時刻-1分 > 固定既定値。
// 新DBのワーカーは最初のマイグレーション適用より前にスナップショットを書けない
// ため、自動導出で旧DBのスナップショットだけが選ばれる (次回DB作り直し時も
// 日付の更新漏れが起きない)。
async function getSnapshotCutoff() {
  if (process.env.B2_RESTORE_SNAPSHOT_CUTOFF) {
    const d = new Date(process.env.B2_RESTORE_SNAPSHOT_CUTOFF);
    if (!Number.isNaN(d.getTime())) return { cutoff: d, source: "env B2_RESTORE_SNAPSHOT_CUTOFF" };
    console.error(`[restore] B2_RESTORE_SNAPSHOT_CUTOFF is not a valid date: ${process.env.B2_RESTORE_SNAPSHOT_CUTOFF}; falling through to auto-derivation`);
  }
  try {
    const rows = await prisma.$queryRawUnsafe(`SELECT MIN("started_at") AS "min" FROM "_prisma_migrations"`);
    const min = rows?.[0]?.min ? new Date(rows[0].min) : null;
    if (min && !Number.isNaN(min.getTime())) {
      return { cutoff: new Date(min.getTime() - 60 * 1000), source: `auto (first migration ${min.toISOString()} minus 1m)` };
    }
  } catch (err) {
    console.error(`[restore] snapshot cutoff auto-derivation failed (using fallback): ${err instanceof Error ? err.message : String(err)}`);
  }
  return { cutoff: SNAPSHOT_CUTOFF_FALLBACK, source: "fallback 2026-11-17T17:55:00.000Z" };
}
// DBが「まっさら」かどうか (復旧マーカー無し かつ Post が0件)。
// 判定不能な場合 (DB到達不能など) は false を返す = 致命扱いしない (劣化起動を維持)。
async function isFreshDb() {
  try {
    const marker = await prisma.$queryRawUnsafe(`SELECT 1 FROM ${quoteIdent(MARKER_TABLE)} WHERE "id" = 'b2-logical-restore-v1' LIMIT 1`);
    if (marker.length) return false;
    const rows = await prisma.$queryRawUnsafe(`SELECT COUNT(*) AS "n" FROM "Post"`);
    return Number(rows?.[0]?.n || 0) === 0;
  } catch {
    return false;
  }
}
// スナップショットの基準時刻はキー時刻から10分引いて使う(再適用は冪等なので安全側)。
const SNAPSHOT_AT_MARGIN_MS = 10 * 60 * 1000;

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

// 予算到達・キャップ超過による正常停止。マーカーは付けず、次回続きから再開する。
class BudgetStop extends Error {}
function isCapError(status, text) {
  return status === 403 && /cap exceeded/i.test(String(text || ""));
}
function todayKey() { return new Date().toISOString().slice(0, 10); }
async function readBudgetTx() {
  try {
    const rows = await prisma.$queryRawUnsafe(
      `SELECT "lastEventKey" FROM ${quoteIdent(PROGRESS_TABLE)} WHERE "id" = '${BUDGET_ROW_PREFIX}${todayKey()}' LIMIT 1`
    );
    const n = rows?.[0]?.lastEventKey ? parseInt(rows[0].lastEventKey, 10) : 0;
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}
async function writeBudgetTx(usedTx) {
  try {
    await prisma.$executeRawUnsafe(
      `INSERT INTO ${quoteIdent(PROGRESS_TABLE)} ("id", "lastEventKey") VALUES ('${BUDGET_ROW_PREFIX}${todayKey()}', $1) ON CONFLICT ("id") DO UPDATE SET "lastEventKey" = EXCLUDED."lastEventKey", "updatedAt" = CURRENT_TIMESTAMP`,
      String(usedTx)
    );
  } catch (err) {
    console.error(`[restore] budget write failed (continuing): ${err instanceof Error ? err.message : String(err)}`);
  }
}
// スナップショットキーから撮影時刻を復元する。
// キー形式: xcord/snapshots/2026-11-17T18-19-00-123Z/Post.jsonl.gz
function parseSnapshotTime(key) {
  const m = String(key).match(/\/snapshots\/(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\//);
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}
function snapshotAtForKey(key) {
  const t = parseSnapshotTime(key);
  return t ? new Date(t.getTime() - SNAPSHOT_AT_MARGIN_MS) : null;
}

// ---- DB 全体スナップショット (pg_dump) 経路 ----

// DB スナップショットが使えない (無い/壊れている/pg_restore が無い) ことを示す。
// この場合は従来の表別スナップショット+全イベントリプレイにフォールバックする。
class SnapshotUnusable extends Error {}

function execFileAsync(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: RESTORE_CMD_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(`${cmd} failed: ${err.message}\n${String(stderr || "").slice(0, 2000)}`);
        e.code = err.code;
        reject(e);
      } else resolve({ stdout, stderr });
    });
  });
}
async function whichCmd(cmd) {
  try {
    await execFileAsync("which", [cmd]);
    return true;
  } catch { return false; }
}
// db-snapshots/<ts>/manifest.json の <ts> を復元する。
function parseDbSnapshotTime(key) {
  const m = String(key).match(/\/db-snapshots\/(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\//);
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}
// イベントファイルのキー時刻を復元する。
// キー形式: <PREFIX>/events/<ts>-<firstId>-<lastId>.jsonl.gz
function parseEventKeyTime(key) {
  const m = String(key).match(/\/events\/(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-/);
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}
// cutoff 以前で最も新しい DB スナップショットの manifest キーを探す。
// cutoff より新しいものは新 DB のワーカーが書いた可能性があるため使わない。
function findDbSnapshot(keys) {
  let best = null;
  let bestTime = null;
  for (const key of keys) {
    if (!key.includes(`/${DB_SNAPSHOT_DIR}/`) || !key.endsWith(`/${DB_SNAPSHOT_MANIFEST}`)) continue;
    const t = parseDbSnapshotTime(key);
    if (!t || t > SNAPSHOT_CUTOFF) continue;
    if (!bestTime || t > bestTime) { best = key; bestTime = t; }
  }
  return best;
}
// B2 からバイナリを1件ダウンロードする (ダンプ/マニフェスト用)。
// tx とバイト数を予算に計上する。ダンプが残りのバイト予算を超える場合は
// BudgetStop ではなく通常エラーにする (翌日になっても予算は同じなので、
// 予算を引き上げるしかないことを明示するため)。
async function downloadBinary(key, budget) {
  if (budget.tx + 1 > DAILY_CLASS_B_BUDGET) {
    throw new BudgetStop(`daily Class B budget reached (${budget.tx}/${DAILY_CLASS_B_BUDGET}); stopping, will resume tomorrow`);
  }
  const u = objectUrl(key);
  const req = signedRequest("GET", u);
  const res = await fetch(u, req);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    if (isCapError(res.status, text)) throw new BudgetStop(`B2 download blocked by daily cap for ${key} (HTTP ${res.status})`);
    throw new Error(`B2 download failed for ${key}: HTTP ${res.status}`);
  }
  const len = Number(res.headers.get("content-length") || 0);
  if (len > 0 && budget.bytes + len > DAILY_BYTES_BUDGET) {
    throw new Error(`B2 object ${key} is ${len} bytes, exceeding the remaining daily download-bytes budget (${DAILY_BYTES_BUDGET - budget.bytes} bytes left); raise B2_RESTORE_BYTES_BUDGET to restore this snapshot`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  budget.tx += 1;
  budget.bytes += buf.length;
  return buf;
}

// DB スナップショット経路: マニフェスト取得 → ダンプ取得・検証 →
// pg_restore (--single-transaction なので失敗時はロールバックされ、
// 空の DB のまま従来経路にフォールバックできる) → migrate deploy で
// スナップショット以降のマイグレーションを適用。
// 成功したら manifest を返す。ダンプが使えない場合は SnapshotUnusable を
// 投げる (呼び出し側が従来経路にフォールバックする)。
// migrate deploy の失敗は致命 (スナップショット適用済みの DB では従来経路は
// 正しく動かないため) で、そのまま投げる。
async function restoreDbSnapshot(manifestKey, budget) {
  const manifestBuf = await downloadBinary(manifestKey, budget);
  let manifest;
  try {
    manifest = JSON.parse(manifestBuf.toString("utf8"));
  } catch {
    throw new SnapshotUnusable(`db snapshot manifest is not valid JSON: ${manifestKey}`);
  }
  if (manifest.format !== DB_SNAPSHOT_FORMAT || !manifest.snapshotAt || !manifest.dumpSha256) {
    throw new SnapshotUnusable(`db snapshot manifest has unexpected format: ${manifestKey}`);
  }
  const snapshotAt = new Date(manifest.snapshotAt);
  if (Number.isNaN(snapshotAt.getTime())) {
    throw new SnapshotUnusable(`db snapshot manifest has invalid snapshotAt: ${manifestKey}`);
  }
  const dirTime = parseDbSnapshotTime(manifestKey);
  if (dirTime && Math.abs(dirTime.getTime() - snapshotAt.getTime()) > 60 * 60 * 1000) {
    console.error(`[restore] WARNING: db snapshot manifest snapshotAt (${manifest.snapshotAt}) differs from its key time (${dirTime.toISOString()}) by over 1h; trusting the manifest value`);
  }
  const dumpKey = manifestKey.slice(0, manifestKey.lastIndexOf("/") + 1) + DB_SNAPSHOT_DUMP;
  const dumpBuf = await downloadBinary(dumpKey, budget);
  if (manifest.dumpBytes && dumpBuf.length !== manifest.dumpBytes) {
    throw new SnapshotUnusable(`db snapshot dump size mismatch: ${dumpKey} is ${dumpBuf.length} bytes, manifest says ${manifest.dumpBytes}`);
  }
  if (sha256(dumpBuf) !== manifest.dumpSha256) {
    throw new SnapshotUnusable(`db snapshot dump sha256 mismatch: ${dumpKey}`);
  }
  if (!(await whichCmd("pg_restore"))) {
    throw new SnapshotUnusable("pg_restore not found in PATH; install postgresql-client (on Render, add it to the build command)");
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required for db snapshot restore");
  const tmpDump = path.join(os.tmpdir(), `xcord-db-restore-${Date.now()}.dump`);
  fs.writeFileSync(tmpDump, dumpBuf);
  try {
    console.log(`[restore] pg_restore ${dumpKey} (${dumpBuf.length} bytes, snapshotAt ${manifest.snapshotAt})`);
    await execFileAsync("pg_restore", [
      "--clean", "--if-exists", "--no-owner", "--no-privileges",
      "--single-transaction", "--exit-on-error",
      "--dbname", databaseUrl, tmpDump,
    ]);
    // 復旧の検証: _prisma_migrations と Post 表が存在すること。
    const chk = await prisma.$queryRawUnsafe(
      `SELECT (SELECT count(*) FROM "_prisma_migrations") AS "migrations", (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'Post') AS "post"`
    );
    if (!chk?.[0] || Number(chk[0].migrations) === 0 || Number(chk[0].post) === 0) {
      throw new SnapshotUnusable("db snapshot verification failed after pg_restore (no migrations or no Post table)");
    }
    console.log(`[restore] pg_restore done (${chk[0].migrations} migrations applied in snapshot); running prisma migrate deploy for newer migrations`);
    const repoRoot = path.join(__dirname, "..");
    await execFileAsync("npx", ["prisma", "migrate", "deploy"], { cwd: repoRoot, env: process.env });
    console.log("[restore] prisma migrate deploy done after db snapshot restore");
  } finally {
    try { fs.unlinkSync(tmpDump); } catch { /* ignore */ }
  }
  return manifest;
}

async function listObjects(budget) {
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
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      if (isCapError(res.status, text)) throw new BudgetStop(`B2 list blocked by daily cap (HTTP ${res.status})`);
      throw new Error(`B2 list failed: HTTP ${res.status}`);
    }
    budget.tx += 1;
    const xml = await res.text();
    for (const m of xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) out.push(m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"));
    const next = xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/);
    token = next ? next[1] : "";
  } while (token);
  return out;
}
// hasHeader: スナップショットは先頭行がヘッダー、イベントはヘッダー無し。
// (2026-11-20 修正: 従来は常に先頭行をヘッダー扱いにしていたため、
// イベントファイルの先頭1件が毎回捨てられていた。)
async function downloadJsonlGz(key, budget, hasHeader) {
  if (budget.tx + 1 > DAILY_CLASS_B_BUDGET) {
    throw new BudgetStop(`daily Class B budget reached (${budget.tx}/${DAILY_CLASS_B_BUDGET}); stopping, will resume tomorrow`);
  }
  const u = objectUrl(key);
  const req = signedRequest("GET", u);
  const res = await fetch(u, req);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    if (isCapError(res.status, text)) throw new BudgetStop(`B2 download blocked by daily cap for ${key} (HTTP ${res.status})`);
    throw new Error(`B2 download failed for ${key}: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  budget.tx += 1;
  budget.bytes += buf.length;
  const text = gunzipSync(buf).toString("utf8");
  const lines = text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  return { header: hasHeader ? lines[0] : null, rows: hasHeader ? lines.slice(1) : lines };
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
// 主キー以外のユニーク制約 (例: Follow の @@unique([followerId, followingId])) は
// ON CONFLICT (主キー) では拾えず、既存行と重なる行で 23505 になる。
// 2026-12-14 本番で Follow の重複により復旧全体が中断したため、重複行は
// その行だけスキップして継続する (既存データは上書き・削除しない)。
// 主キー一致の更新がユニーク制約に触れた場合も文は原子的に失敗し、
// 既存行は変わらないので、そのままスキップしてよい。
function isUniqueViolationError(error) {
  return error?.meta?.code === "23505" || String(error?.message || "").includes("23505") || String(error?.message || "").includes("duplicate key value violates unique constraint");
}
// 行データ自体が現行スキーマに合わないエラー (NOT NULL 追加列・enum 値廃止・
// 型/長さ超過など)。2026-12-14 本番で SupportTicket の次の表の行エラーにより
// 復旧全体が中断したため、該当行だけスキップして継続する (件数はログに出す)。
// FK (23503) はここに含めない: 親表の復旧後に再試行する deferred 経路へ回す。
const ROW_DATA_ERROR_CODES = new Set(["23502", "23514", "22P02", "22001", "22003", "22007", "22008", "42804"]);
function isRowDataError(error) {
  if (error?.meta?.code && ROW_DATA_ERROR_CODES.has(String(error.meta.code))) return true;
  const msg = String(error?.message || "");
  return /violates not-null constraint|violates check constraint|invalid input value for enum|value too long for type|numeric field overflow|invalid input syntax/.test(msg);
}
// 戻り値: "applied" | "duplicate" (ユニーク重複でスキップ) |
//         "skipped" (行データ不正でスキップ) | false (主キー無し等で対象外)
const tableColumnsCache = new Map();
async function getTableColumns(table) {
  if (!tableColumnsCache.has(table)) {
    try {
      const rows = await prisma.$queryRawUnsafe(
        `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, table);
      tableColumnsCache.set(table, new Set(rows.map(r => r.name)));
    } catch {
      tableColumnsCache.set(table, null);
    }
  }
  return tableColumnsCache.get(table);
}
async function restoreRow(table, row, pk) {
  if (!pk.length || !row || typeof row !== "object") return false;
  // スナップショット行に現行スキーマに無い列 (migration 未配布の列など) が
  // 混ざると 42703 で表全体が失敗する (2026-12-16 Post.pinnedReplyAt)。
  // 実在する列だけに絞って投入する。
  const columns = await getTableColumns(table);
  if (columns && columns.size) {
    row = Object.fromEntries(Object.entries(row).filter(([k]) => columns.has(k)));
    if (!pk.every(k => k in row)) return false;
  }
  const tableSql = quoteIdent(table);
  const excluded = Object.keys(row).filter(k => !pk.includes(k)).map(k => `${quoteIdent(k)} = EXCLUDED.${quoteIdent(k)}`).join(", ");
  const conflictTarget = pk.map(quoteIdent).join(", ");
  const sql = `INSERT INTO ${tableSql} SELECT * FROM jsonb_populate_record(NULL::${tableSql}, $1::jsonb) ON CONFLICT (${conflictTarget}) DO ${excluded ? `UPDATE SET ${excluded}` : "NOTHING"}`;
  try {
    await prisma.$executeRawUnsafe(sql, JSON.stringify(row));
    return "applied";
  } catch (error) {
    if (isUniqueViolationError(error)) return "duplicate";
    if (isRowDataError(error)) return "skipped";
    throw error;
  }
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
    try {
      await prisma.$executeRawUnsafe(
        `UPDATE "Server" SET "welcomeChannelId" = $1, "aiChannelId" = $2 WHERE "id" = $3`,
        welcomeChannelId,
        aiChannelId,
        row.id,
      );
    } catch (error) {
      if (!isUniqueViolationError(error)) throw error;
      console.log(`[restore] server channel links skipped for ${row.id} (unique violation)`);
    }
  }
}
function isForeignKeyError(error) {
  return error?.meta?.code === "23503" || String(error?.message || "").includes("violates foreign key constraint");
}
function isSkippedRestoreTable(table) {
  return table === MARKER_TABLE || table === PROGRESS_TABLE || table === "_prisma_migrations" || table === "BackupEvent";
}

async function main() {
  if (!enabled()) {
    if (process.env.XCORD_AUTO_RESTORE === "true") console.log("[restore] enabled but B2 credentials are incomplete; skipping");
    return;
  }
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS ${quoteIdent(MARKER_TABLE)} ("id" TEXT PRIMARY KEY, "completedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  // 進捗テーブル: イベントリプレイの境目 (処理済みのうち最も新しいファイルのキー)。
  // 古い順に処理するため、境目より古いファイルは処理済み、新しいものが残り。
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS ${quoteIdent(PROGRESS_TABLE)} ("id" TEXT PRIMARY KEY, "lastEventKey" TEXT NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  const marker = await prisma.$queryRawUnsafe(`SELECT 1 FROM ${quoteIdent(MARKER_TABLE)} WHERE "id" = 'b2-logical-restore-v1' LIMIT 1`);
  if (marker.length) {
    console.log("[restore] already completed; skipping");
    return;
  }
  const resolved = await getSnapshotCutoff();
  SNAPSHOT_CUTOFF = resolved.cutoff;
  const budget = { tx: await readBudgetTx(), bytes: 0 };
  if (budget.tx >= DAILY_CLASS_B_BUDGET) {
    console.log(`[restore] daily Class B budget already used (${budget.tx}/${DAILY_CLASS_B_BUDGET}); skipping B2 work today, will resume tomorrow`);
    return;
  }
  console.log(`[restore] starting (daily Class B budget ${DAILY_CLASS_B_BUDGET}, already used ${budget.tx}; snapshot cutoff ${SNAPSHOT_CUTOFF.toISOString()} [${resolved.source}])`);
  try {
    await runRestore(budget);
  } catch (err) {
    if (err instanceof BudgetStop) {
      console.log(`[restore] stopped cleanly on budget/cap: ${err.message} (used ${budget.tx} Class B this run, ${budget.bytes} bytes). Progress is saved; will resume next run.`);
      await writeBudgetTx(budget.tx);
      return;
    }
    throw err;
  }
  await writeBudgetTx(budget.tx);
}

async function runRestore(budget) {
  const keys = await listObjects(budget);
  await writeBudgetTx(budget.tx);
  const snapshotKeys = keys.filter(k => k.includes(`/${"snapshots"}/`) && k.endsWith(".jsonl.gz"));
  const eventKeys = keys.filter(k => k.includes(`/${"events"}/`) && k.endsWith(".jsonl.gz")).sort();
  if (!snapshotKeys.length && !eventKeys.length) throw new Error("No snapshot or event objects found in the configured B2 prefix");

  // ---- DB 全体スナップショット経路 (主系) ----
  // まっさらな DB のときだけ試す。データのある DB に pg_restore --clean を
  // かけると既存データを消してしまうため、データあり・無マーカーの DB は
  // 従来の表別スナップショット経路で安全に復旧する。
  // pg_restore は --single-transaction なので、失敗時はロールバックされ
  // 空の DB のまま従来経路にフォールバックできる。なお pg_restore が
  // XcordRestoreProgress を作り直すため、この後の frontier 読み取りは
  // DB スナップショット経路では常に null になる (テールはスナップショットの
  // 境目から始めるので正しい)。
  let globalEventBoundary = null;
  let snapshotFailedTables = [];
  let dbSnapshotManifest = null;
  const dbSnapKey = findDbSnapshot(keys);
  if (dbSnapKey) {
    if (!(await isFreshDb())) {
      console.log(`[restore] db snapshot ${dbSnapKey} exists but the database already has data (no marker); skipping the db snapshot path and using the logical snapshot path instead`);
    } else {
      try {
        dbSnapshotManifest = await restoreDbSnapshot(dbSnapKey, budget);
        globalEventBoundary = new Date(new Date(dbSnapshotManifest.snapshotAt).getTime() - SNAPSHOT_AT_MARGIN_MS);
        console.log(`[restore] db snapshot restored (snapshotAt ${dbSnapshotManifest.snapshotAt}); tail replay boundary is ${globalEventBoundary.toISOString()}`);
        try {
          await prisma.$executeRawUnsafe(
            `INSERT INTO ${quoteIdent(PROGRESS_TABLE)} ("id", "lastEventKey") VALUES ('${DB_SNAPSHOT_ROW_ID}', $1) ON CONFLICT ("id") DO UPDATE SET "lastEventKey" = EXCLUDED."lastEventKey", "updatedAt" = CURRENT_TIMESTAMP`,
            dbSnapKey
          );
        } catch (err) {
          console.error(`[restore] db snapshot progress write failed (continuing): ${err instanceof Error ? err.message : String(err)}`);
        }
        await writeBudgetTx(budget.tx);
      } catch (err) {
        if (err instanceof SnapshotUnusable) {
          console.error(`[restore] db snapshot unusable (${err.message}); falling back to the logical snapshot path`);
          dbSnapshotManifest = null;
          globalEventBoundary = null;
        } else {
          throw err;
        }
      }
    }
  } else {
    console.log("[restore] no db snapshot found; using the logical snapshot path");
  }

  // cutoff より新しいスナップショット(新DBのワーカーが書いたもの)は使わない。
  const latest = new Map();
  for (const key of snapshotKeys) {
    const t = parseSnapshotTime(key);
    if (!t || t > SNAPSHOT_CUTOFF) continue;
    const table = tableNameFromSnapshot(key);
    if (isSkippedRestoreTable(table)) continue;
    if (!latest.has(table) || key > latest.get(table)) latest.set(table, key);
  }
  const fingerprint = sha256([...latest.entries()].map(([t, k]) => `${t}=${k}`).sort().join("\n"));
  let maxSnapshotAt = null;
  for (const key of latest.values()) {
    const at = snapshotAtForKey(key);
    if (at && (!maxSnapshotAt || at > maxSnapshotAt)) maxSnapshotAt = at;
  }
  // イベントの skip 判定用に、表ごとのスナップショット基準時刻を用意する。
  const snapshotAt = new Map();
  for (const [table, key] of latest) {
    const at = snapshotAtForKey(key);
    if (at) snapshotAt.set(table, at);
  }

  // 進捗テーブルから境目を読む。
  let frontier = null;
  try {
    const rows = await prisma.$queryRawUnsafe(
      `SELECT "lastEventKey" FROM ${quoteIdent(PROGRESS_TABLE)} WHERE "id" = '${PROGRESS_ROW_ID}' LIMIT 1`
    );
    frontier = rows?.[0]?.lastEventKey || null;
  } catch (err) {
    console.error(`[restore] progress read failed (continuing without resume): ${err instanceof Error ? err.message : String(err)}`);
  }
  let storedSnap = null;
  try {
    const rows = await prisma.$queryRawUnsafe(
      `SELECT "lastEventKey" FROM ${quoteIdent(PROGRESS_TABLE)} WHERE "id" = '${SNAPSHOT_ROW_ID}' LIMIT 1`
    );
    if (rows?.[0]?.lastEventKey) storedSnap = JSON.parse(rows[0].lastEventKey);
  } catch (err) {
    console.error(`[restore] snapshot fingerprint read failed (continuing): ${err instanceof Error ? err.message : String(err)}`);
  }

  // 基準時刻が後退した場合や、旧コードからの移行時(指紋なし)は、境目を
  // リセットして全イベントファイルを見直す。旧コードではライブスナップ
  // ショットを基準にイベントが skip されていたため、境目が進んでいても
  // 未適用のイベントがあり得る。適用は冪等(upsert)のため再処理は安全。
  const storedAt = storedSnap?.at ? new Date(storedSnap.at) : null;
  if (frontier && (!storedSnap || (storedAt && maxSnapshotAt && maxSnapshotAt < storedAt))) {
    console.log(`[restore] snapshot baseline untrusted/moved back (${storedAt ? storedAt.toISOString() : "none"} -> ${maxSnapshotAt ? maxSnapshotAt.toISOString() : "none"}); resetting event frontier so all files are re-examined`);
    await prisma.$executeRawUnsafe(`DELETE FROM ${quoteIdent(PROGRESS_TABLE)} WHERE "id" = '${PROGRESS_ROW_ID}'`);
    frontier = null;
  }

  if (!latest.size) {
    console.log("[restore] no eligible snapshots before cutoff; skipping snapshot phase (events will fill the gap)");
  } else if (storedSnap && storedSnap.fp === fingerprint && !(storedSnap.failed || []).length) {
    console.log(`[restore] snapshots already applied (fingerprint match, ${latest.size} tables); skipping snapshot phase`);
  } else if (dbSnapshotManifest) {
    // DB スナップショットで復旧済みのため、表別スナップショットは不要。
    // 指紋は書かない (後で DB スナップショットが無くなった場合に、
    // 表別スナップショットを適用済みと誤認するのを防ぐ)。
    console.log(`[restore] db snapshot already restored; skipping logical snapshot phase (${latest.size} tables not applied)`);
  } else {
    // 前回失敗した表だけ再試行する (指紋一致時)。全表再DLで Class B 予算を
    // 食い潰さないため。
    const retryOnly = storedSnap && storedSnap.fp === fingerprint && (storedSnap.failed || []).length
      ? storedSnap.failed
      : null;
    if (retryOnly) console.log(`[restore] retrying ${retryOnly.length} previously failed snapshot table(s): ${retryOnly.join(", ")}`);
    snapshotFailedTables = await restoreSnapshots(latest, budget, retryOnly);
    try {
      await prisma.$executeRawUnsafe(
        `INSERT INTO ${quoteIdent(PROGRESS_TABLE)} ("id", "lastEventKey") VALUES ('${SNAPSHOT_ROW_ID}', $1) ON CONFLICT ("id") DO UPDATE SET "lastEventKey" = EXCLUDED."lastEventKey", "updatedAt" = CURRENT_TIMESTAMP`,
        JSON.stringify({ fp: fingerprint, at: maxSnapshotAt ? maxSnapshotAt.toISOString() : null, failed: snapshotFailedTables })
      );
    } catch (err) {
      console.error(`[restore] snapshot fingerprint write failed (continuing): ${err instanceof Error ? err.message : String(err)}`);
    }
    await writeBudgetTx(budget.tx);
  }

  // イベントリプレイは古い順 (時系列順)。進捗テーブルに境目があれば、
  // それより古いファイルは処理済みなので飛ばし、続きから再開する。
  // (ファイルのダウンロードは1ファイル単位で成功か失敗かなので、
  // 境目の更新はファイルの全イベント適用後に行う。)
  // eventKeys は昇順 (古い→新しい)。境目より新しいものだけ残す。
  // (境目そのものは処理済みなので含めない。境目より新しいファイルは未処理なのが保証される。)
  // 時系列順に盲目的に上書き (INSERT ... ON CONFLICT DO UPDATE / DELETE) することで、
  // 最終状態は「全イベントを発生順に適用した結果」と一致する (新しい順だと
  // 古い更新が新しい更新を上書きし、削除した行が復活する)。
  // さらに、キー時刻が境目より EVENT_KEY_TIME_MARGIN_MS 以上古いファイルは
  // ダウンロード自体を飛ばす (中身は全て境目以前で、per-event 判定でも
  // skip されるため)。これにより、数千件の古いイベントファイルがあっても
  // Class B を消費しない。キー時刻が読めないファイルは安全側で残す。
  const minBoundary = dbSnapshotManifest
    ? globalEventBoundary
    : [...snapshotAt.values()].reduce((m, d) => (!m || d < m ? d : m), null);
  let skippedByKeyTime = 0;
  const pendingKeys = eventKeys
    .filter((k) => !frontier || k > frontier)
    .filter((k) => {
      if (!minBoundary) return true;
      const t = parseEventKeyTime(k);
      if (!t) return true;
      if (t.getTime() < minBoundary.getTime() - EVENT_KEY_TIME_MARGIN_MS) {
        skippedByKeyTime++;
        return false;
      }
      return true;
    })
    .sort();
  console.log(`[restore] replaying ${pendingKeys.length} of ${eventKeys.length} event files, oldest first (chronological)${frontier ? ` (resuming after ${frontier})` : ""}${skippedByKeyTime ? `; ${skippedByKeyTime} old file(s) skipped by key time (before boundary ${minBoundary.toISOString()})` : ""}`);
  const pkCache = new Map();
  const seen = new Set();
  let filesDone = 0;
  let skippedDuplicateEvents = 0;
  let skippedRowEvents = 0;
  for (const key of pendingKeys) {
    const pack = await downloadJsonlGz(key, budget, false);
    for (const event of pack.rows.sort((a, b) => String(a.changedAt).localeCompare(String(b.changedAt)))) {
      if (!event.id || seen.has(String(event.id))) continue;
      seen.add(String(event.id));
      const table = tableNameFromEvent(event);
      if (isSkippedRestoreTable(table)) continue;
      // DB スナップショット経路では表別スナップショットの境目ではなく、
      // ダンプの撮影時刻 (マージン付き) を全表共通の境目にする。
      const at = dbSnapshotManifest ? globalEventBoundary : snapshotAt.get(table);
      if (at && new Date(event.changedAt) <= at) continue;
      const pk = pkCache.get(table) || await getPrimaryKey(table);
      pkCache.set(table, pk);
      if (event.operation === "DELETE") await deleteRow(table, event.oldData, pk);
      else {
        const applied = await restoreRow(table, event.rowData, pk);
        if (applied === "duplicate" || applied === false) skippedDuplicateEvents++;
        else if (applied === "skipped") skippedRowEvents++;
      }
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
    if (filesDone % 50 === 0) await writeBudgetTx(budget.tx);
    if (filesDone % 100 === 0) console.log(`[restore] events progress: ${filesDone}/${pendingKeys.length} files`);
    if (budget.bytes > DAILY_BYTES_BUDGET) {
      throw new BudgetStop(`daily download-bytes budget reached (${budget.bytes} bytes); stopping, will resume next run`);
    }
  }
  if (snapshotFailedTables.length) {
    // 失敗表が残る間は完了マーカーを付けない。イベント境目は保存済みなので、
    // 次回は失敗表の再試行＋残りイベントから再開する。
    throw new Error(`snapshot restore incomplete; failed table(s): ${snapshotFailedTables.join(", ")} (events replayed up to frontier; will retry failed tables next run)`);
  }
  await prisma.$executeRawUnsafe(`INSERT INTO ${quoteIdent(MARKER_TABLE)} ("id") VALUES ('b2-logical-restore-v1') ON CONFLICT ("id") DO NOTHING`);
  console.log(`[restore] completed: ${latest.size} tables, ${seen.size} events scanned${skippedDuplicateEvents ? `, ${skippedDuplicateEvents} duplicate event row(s) skipped` : ""}${skippedRowEvents ? `, ${skippedRowEvents} invalid event row(s) skipped` : ""}`);
}

// スナップショットを1テーブルずつ DL→投入する(全テーブル分の行をメモリに
// 溜めない)。外部キーで弾かれた表は次パスで再DLして再試行する。
async function restoreSnapshots(latest, budget, onlyTables = null) {
  let serverRowsForLinks = [];
  let pendingTables = onlyTables ? onlyTables.filter(t => latest.has(t)) : [...latest.keys()];
  const initialCount = pendingTables.length;
  const failedTables = [];
  // パス上限は初期表数で固定する (従来は縮小する pendingTables.length で
  // 毎回評価していたため、deferred が残ったままループを抜けて成功扱いに
  // なる可能性があった)。
  for (let pass = 1; pendingTables.length && pass <= initialCount + 2; pass++) {
    const deferred = [];
    let restoredTables = 0;
    for (const table of pendingTables) {
      try {
        const pack = await downloadJsonlGz(latest.get(table), budget, true);
        const pk = await getPrimaryKey(table);
        if (table === "Server") serverRowsForLinks = pack.rows.map(row => ({ ...row }));
        let skippedDuplicates = 0;
        let skippedRows = 0;
        // 自己参照FK (Post.parentId / quotePostId 等) は行順次第で親が未投入。
        // 表全体を deferred にすると同じ行で永久に止まる (2026-12-16 Post)。
        // 行単位でFK失敗を後回しにし、進展が無くなるまで複数パス回す。
        let pendingRows = pack.rows.map(row => table === "Server" ? { ...row, welcomeChannelId: null, aiChannelId: null } : row);
        let lastFkError = null;
        for (let rowPass = 0; pendingRows.length; rowPass++) {
          const deferredRows = [];
          let progressed = 0;
          for (const row of pendingRows) {
            try {
              const applied = await restoreRow(table, row, pk);
              if (applied === "duplicate" || applied === false) skippedDuplicates++;
              else if (applied === "skipped") skippedRows++;
              progressed++;
            } catch (error) {
              if (isForeignKeyError(error)) { deferredRows.push(row); lastFkError = error; continue; }
              throw error;
            }
          }
          if (!deferredRows.length) { pendingRows = []; break; }
          if (!progressed) {
            // 親がスナップショットにもDBにも無い自己参照は、参照を外して
            // 行自体は残す。それでも駄目なら表ごと deferred に回す。
            let rescued = 0;
            const stillDeferred = [];
            for (const row of deferredRows) {
              const nulled = { ...row };
              let changed = false;
              for (const key of ["parentId", "quotePostId"]) {
                if (nulled[key]) { nulled[key] = null; changed = true; }
              }
              if (!changed) { stillDeferred.push(row); continue; }
              try {
                const applied = await restoreRow(table, nulled, pk);
                if (applied === "duplicate" || applied === false) skippedDuplicates++;
                else if (applied === "skipped") skippedRows++;
                rescued++;
              } catch (error) {
                if (isForeignKeyError(error)) { stillDeferred.push(row); lastFkError = error; continue; }
                throw error;
              }
            }
            if (rescued) console.log(`[restore] snapshot ${table}: ${rescued} row(s) restored with dangling self-reference nulled`);
            if (!stillDeferred.length) { pendingRows = []; break; }
            if (!rescued) throw lastFkError;
            pendingRows = stillDeferred;
            continue;
          }
          pendingRows = deferredRows;
        }
        console.log(`[restore] snapshot restored: ${table} (${pack.rows.length} rows${skippedDuplicates ? `, ${skippedDuplicates} duplicate(s) skipped` : ""}${skippedRows ? `, ${skippedRows} invalid row(s) skipped` : ""})`);
        restoredTables++;
      } catch (error) {
        if (error instanceof BudgetStop) throw error;
        if (isForeignKeyError(error)) { deferred.push(table); continue; }
        // 表単位の失敗 (DL・パース・想定外エラー) で全体を止めない。
        // 記録して次の表へ進み、次回実行で失敗表だけ再試行する。
        console.error(`[restore] snapshot table failed (continuing with other tables): ${table}: ${error instanceof Error ? error.message : String(error)}`);
        failedTables.push(table);
      }
    }
    if (!deferred.length) { pendingTables = []; break; }
    if (!restoredTables && deferred.length === pendingTables.length) {
      console.error(`[restore] unable to resolve foreign-key dependencies for: ${deferred.join(", ")} (continuing; will retry next run)`);
      failedTables.push(...deferred);
      pendingTables = [];
      break;
    }
    pendingTables = deferred;
  }
  if (pendingTables.length) {
    console.error(`[restore] snapshot tables still deferred after all passes: ${pendingTables.join(", ")} (continuing; will retry next run)`);
    failedTables.push(...pendingTables);
  }
  try {
    await restoreServerChannelLinks(serverRowsForLinks);
  } catch (error) {
    console.error(`[restore] server channel links failed (continuing): ${error instanceof Error ? error.message : String(error)}`);
  }
  return [...new Set(failedTables)];
}

// 復元失敗時の終了コード (2026-11-20 修正)。
// 従来 (P0-8): 常に exit 0 でサーバーを起動していた。B2 の一時的な障害で
// サイト自体が上がらないのを防ぐためだったが、DBがまっさらな状態での災害復旧
// に失敗しても同じ扱いで、途中のDBのままサービスが開いてしまっていた。
// 現在の区分:
//  - DBがまっさら (復旧マーカー無し かつ Post 0件) で復元に失敗 -> exit 1 (致命)。
//    package.json の start チェーンが止まり、サーバーは上がらない。復旧を直して
//    再デプロイすること。XCORD_RESTORE_STRICT=true でも同じ扱いになる。
//  - DBにデータがある (マーカー有り or Post 有り) 場合の失敗 -> exit 0 (従来通り)。
//    B2 の一時障害でサイトを落とさない。bootRecovery が15分ごとに再試行する。
//  - 予算切れによる正常停止 (BudgetStop) は失敗ではないため、常に exit 0 で
//    終わり、翌日 (枠リセット後) に境目から再開する。
main().catch(async err => {
  console.error(`[restore] failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
  const strict = process.env.XCORD_RESTORE_STRICT === "true";
  const fresh = await isFreshDb();
  if (strict || fresh) {
    console.error(`[restore] FATAL: restore failed on a fresh database${strict ? " (XCORD_RESTORE_STRICT=true)" : ""}; refusing to start the server with an unrestored database (exit 1). Fix B2/restore and redeploy.`);
    process.exitCode = 1;
  } else {
    console.error("[restore] continuing without B2 restore; server will start with the current database state");
    process.exitCode = 0;
  }
}).finally(() => prisma.$disconnect());
