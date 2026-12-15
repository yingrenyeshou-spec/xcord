/*
 * 起動時マイグレーション (package.json "start" の先頭。O-04, 2026-12-15)。
 *
 * 従来: `(npx prisma migrate deploy || echo "[migrate] DB unreachable; ...")`
 * 失敗の理由を問わず echo で握り潰して起動していたため、DB には届いている
 * のにマイグレーション自体が壊れている (SQL エラー・失敗済みマイグレーション
 * P3009・checksum 不一致など) 新リリースでも「正常に起動した」扱いになり、
 * 旧スキーマのまま新コードがトラフィックを受けていた。
 *
 * 現在の区分:
 *  - 成功 -> exit 0。
 *  - DB に到達できない (接続拒否・DNS・接続タイムアウト・接続切断など
 *    一時的な到達不能) -> 警告を出して exit 0 で続行する。サーバーは
 *    DB 停止中でも起動して案内を出し、src/lib/bootRecovery.js が
 *    60 秒ごとに到達確認して migrate deploy -> restore を再実行する
 *    既存挙動を壊さないため。ただし「正常」ではなく degraded である
 *    ことをログに明記する (readiness / health 側の扱いは別班担当)。
 *  - それ以外の失敗 (マイグレーション自体の失敗、認証失敗、DATABASE_URL
 *    未設定、未知のエラー) -> exit 1 で起動を止める。Render では start が
 *    失敗したデプロイは live にならず、直前の正常なデプロイが残る。
 *    同一リリースの再起動でも、壊れたスキーマで黙って動き続けるより
 *    明確に失敗して気づける方を選ぶ。
 *
 * Render の preDeployCommand (render.yaml) との関係:
 *  pre-deploy コマンドは有料 Web サービスでのみ実行され、無料プランでは
 *  実行されない (Render 公式ドキュメント / Prisma 公式ガイド)。現行の
 *  無料プランではこの start 側が唯一のマイグレーション実行箇所であり、
 *  だからこそここで失敗を握り潰してはいけない。有料プランに移って
 *  preDeploy が効くようになっても、start 側は適用済みなら即成功する
 *  冪等な再確認として残してよい (二重実行しても migrate deploy は
 *  未適用分だけを適用する)。
 *
 * 分類は出力文字列に対する保守的な判定で、到達不能と断定できるもの
 * だけを "unreachable" にし、それ以外はすべて "fatal" (fail closed)。
 * 誤分類のリスク: DB 停止の出方が未知のパターンだと fatal になり、
 * DB 復旧まで再起動ループになる。その場合はログの [migrate] FATAL を
 * 見てこの分類パターンを追加すること (黙って旧スキーマで動くより安全側)。
 */
"use strict";

const { spawnSync } = require("child_process");
const path = require("path");

// DB に到達できないことを示す Prisma エラーコード / ネットワークエラー。
// P1001: Can't reach database server
// P1002: The database server was reached but timed out (接続確立のタイムアウト)
// P1017: Server has closed the connection
const UNREACHABLE_PATTERNS = [
  /\bP1001\b/,
  /\bP1002\b/,
  /\bP1017\b/,
  /Can't reach database server/i,
  /timed out.*(?:connect|connection)|connect.*timed out/i,
  /\bECONNREFUSED\b/,
  /\bECONNRESET\b/,
  /\bETIMEDOUT\b/,
  /\bEAI_AGAIN\b/,
  /\bENOTFOUND\b/,
  /\bEHOSTUNREACH\b/,
  /\bENETUNREACH\b/,
  /getaddrinfo (?:ENOTFOUND|EAI_AGAIN)/i,
  /Connection terminated unexpectedly/i,
  /server closed the connection/i,
  /Connection to .* timed out/i,
];

// 設定ミス・認証失敗など、待っても直らないもの。到達不能パターンより
// 先に判定する (例: DATABASE_URL 未設定の文面に接続系の語が混ざっても
// degraded 起動にしない)。
const FATAL_PATTERNS = [
  /Environment variable not found: DATABASE_URL/i,
  /\bP1000\b/, // Authentication failed
  /\bP1003\b/, // Database does not exist
  /\bP1010\b/, // User was denied access
  /\bP1011\b/, // TLS connection error
  /\bP1012\b/, // Schema validation error
  /\bP3009\b/, // migrate found failed migrations
  /\bP3018\b/, // A migration failed to apply
  /migration.*(?:failed|checksum)/i,
  /was modified after it was applied/i,
];

/**
 * migrate deploy の失敗出力を分類する純関数。
 * @param {string} output stdout+stderr
 * @returns {"unreachable"|"fatal"}
 */
function classifyMigrateFailure(output) {
  const text = String(output || "");
  for (const pattern of FATAL_PATTERNS) {
    if (pattern.test(text)) return "fatal";
  }
  for (const pattern of UNREACHABLE_PATTERNS) {
    if (pattern.test(text)) return "unreachable";
  }
  return "fatal";
}

function main() {
  // npx 経由だとネットワーク取得に走る可能性があるため、インストール済みの
  // prisma CLI を直接実行する (node_modules は build 時に用意される)。
  const prismaCli = path.join(__dirname, "..", "node_modules", "prisma", "build", "index.js");
  const result = spawnSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: process.env,
  });
  const stdout = result.stdout || "";
  const stderr = result.stderr || "";
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);

  if (result.error) {
    console.error(`[migrate] FATAL: could not run prisma migrate deploy: ${result.error.message}`);
    process.exitCode = 1;
    return;
  }
  if (result.status === 0) {
    return;
  }

  const kind = classifyMigrateFailure(`${stdout}\n${stderr}`);
  if (kind === "unreachable") {
    console.error(
      "[migrate] DEGRADED: database unreachable; starting without migration " +
        "(boot-recovery will retry migrate deploy in background). " +
        "This release is NOT fully applied until boot-recovery succeeds."
    );
    return;
  }
  console.error(
    `[migrate] FATAL: prisma migrate deploy failed (exit ${result.status}) while the ` +
      "database was reachable or the failure is not a known connectivity error. " +
      "Refusing to start this release against an unmigrated schema. " +
      "Fix the migration / DATABASE_URL configuration and redeploy."
  );
  process.exitCode = 1;
}

if (require.main === module) {
  main();
}

module.exports = { classifyMigrateFailure };
