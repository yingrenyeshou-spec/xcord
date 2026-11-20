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
  } else if (storedSnap && storedSnap.fp === fingerprint) {
    console.log(`[restore] snapshots already applied (fingerprint match, ${latest.size} tables); skipping snapshot phase`);
  } else {
    await restoreSnapshots(latest, budget);
    try {
      await prisma.$executeRawUnsafe(
        `INSERT INTO ${quoteIdent(PROGRESS_TABLE)} ("id", "lastEventKey") VALUES ('${SNAPSHOT_ROW_ID}', $1) ON CONFLICT ("id") DO UPDATE SET "lastEventKey" = EXCLUDED."lastEventKey", "updatedAt" = CURRENT_TIMESTAMP`,
        JSON.stringify({ fp: fingerprint, at: maxSnapshotAt ? maxSnapshotAt.toISOString() : null })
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
  const pendingKeys = eventKeys
    .filter((k) => !frontier || k > frontier)
    .sort();
  console.log(`[restore] replaying ${pendingKeys.length} of ${eventKeys.length} event files, oldest first (chronological)${frontier ? ` (resuming after ${frontier})` : ""}`);
  const pkCache = new Map();
  const seen = new Set();
  let filesDone = 0;
  for (const key of pendingKeys) {
    const pack = await downloadJsonlGz(key, budget, false);
    for (const event of pack.rows.sort((a, b) => String(a.changedAt).localeCompare(String(b.changedAt)))) {
      if (!event.id || seen.has(String(event.id))) continue;
      seen.add(String(event.id));
      const table = tableNameFromEvent(event);
      if (isSkippedRestoreTable(table)) continue;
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
    if (filesDone % 50 === 0) await writeBudgetTx(budget.tx);
    if (filesDone % 100 === 0) console.log(`[restore] events progress: ${filesDone}/${pendingKeys.length} files`);
    if (budget.bytes > DAILY_BYTES_BUDGET) {
      throw new BudgetStop(`daily download-bytes budget reached (${budget.bytes} bytes); stopping, will resume next run`);
    }
  }
  await prisma.$executeRawUnsafe(`INSERT INTO ${quoteIdent(MARKER_TABLE)} ("id") VALUES ('b2-logical-restore-v1') ON CONFLICT ("id") DO NOTHING`);
  console.log(`[restore] completed: ${latest.size} tables, ${seen.size} events scanned`);
}

// スナップショットを1テーブルずつ DL→投入する(全テーブル分の行をメモリに
// 溜めない)。外部キーで弾かれた表は次パスで再DLして再試行する。
async function restoreSnapshots(latest, budget) {
  let serverRowsForLinks = [];
  let pendingTables = [...latest.keys()];
  for (let pass = 1; pendingTables.length && pass <= pendingTables.length + 2; pass++) {
    const deferred = [];
    let restoredTables = 0;
    for (const table of pendingTables) {
      try {
        const pack = await downloadJsonlGz(latest.get(table), budget, true);
        const pk = await getPrimaryKey(table);
        if (table === "Server") serverRowsForLinks = pack.rows.map(row => ({ ...row }));
        for (const row of pack.rows) {
          await restoreRow(table, table === "Server" ? { ...row, welcomeChannelId: null, aiChannelId: null } : row, pk);
        }
        console.log(`[restore] snapshot restored: ${table} (${pack.rows.length} rows)`);
        restoredTables++;
      } catch (error) {
        if (isForeignKeyError(error)) deferred.push(table);
        else throw error;
      }
    }
    if (!deferred.length) break;
    if (!restoredTables && deferred.length === pendingTables.length) {
      throw new Error(`Unable to resolve foreign-key dependencies for: ${deferred.join(", ")}`);
    }
    pendingTables = deferred;
  }
  await restoreServerChannelLinks(serverRowsForLinks);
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
