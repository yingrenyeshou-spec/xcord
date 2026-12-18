// O-NEW222〜228 (オンライン編 2026-12-18 17:06) の回帰テスト。
// server.js は起動なしに読めないため経路の静的確認で検証する
// (実機・複数タブ確認は別途)。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const server = readFileSync(new URL("../server.js", import.meta.url), "utf8");
const online = readFileSync(new URL("../src/components/games/FighterOnline.tsx", import.meta.url), "utf8");
const net = readFileSync(new URL("../src/lib/fighterNet.ts", import.meta.url), "utf8");

test("O-NEW222: recover は対戦中 > 待機中 > 終了済み の優先順位", () => {
  assert.match(server, /O-NEW222: 優先順位は対戦中 \(fighting\/paused\) > 待機中 \(waiting\)/);
  assert.match(server, /const liveMatch = activeMatch \|\| waitingMatch;/);
  // 走査順で最初の非終了を即 return する旧経路が無い
  assert.doesNotMatch(server, /if \(match\.status !== "over"\) \{\n\s+return reply\(\{ ok: true, matchId: match\.id/);
});

test("O-NEW223: 共有リプレイは並べ替え順ごとのカーソルで続きが読める", () => {
  assert.match(server, /O-NEW223: カーソルは並べ替え順ごとのキーで持つ/);
  assert.match(server, /\{ yeahCount: cy, createdAt: curDate, id: \{ lt: cursor\.id \} \}/);
  assert.match(server, /const hasMore = rows\.length > 50;/);
  assert.match(server, /nextCursor/);
  assert.match(net, /FighterSharedReplayCursor/);
  assert.match(online, /もっと見る/);
  assert.match(online, /cursor: append && sharedReplayCursor \? sharedReplayCursor : undefined/);
});

test("O-NEW224: 定型文は観戦待ち不可・lastActive/ログを進めない", () => {
  assert.match(server, /O-NEW224: 試合中入室待ち \(pendingSpectators\) はまだ観客席に/);
  assert.match(server, /if \(!isPlayer && !isSpec && !isQueued\) return reply\(\{ ok: false, error: "not-in-arena" \}\);/);
  const arenaMsg = server.slice(server.indexOf('socket.on("fighter:arena-message"'), server.indexOf('socket.on("fighter:taunt-message"'));
  assert.doesNotMatch(arenaMsg, /match\.lastActive = Date\.now\(\)/);
  assert.doesNotMatch(arenaMsg, /fighterArenaLogPush/);
});

test("O-NEW225: 観戦予想は照合確定まで消費されず、勝者=2位は弾く", () => {
  assert.match(server, /error: "same-slot"/);
  assert.match(server, /O-NEW225: 予想は照合が確定するまで消さない/);
  assert.match(server, /consumePrediction\(\); \/\/ O-NEW225/);
  assert.match(server, /releasePrediction\(\);\n\s+return reply\(\{ ok: false, error: "unverifiable" \}\);/);
  // 照合前に無条件削除する旧経路が無い
  assert.doesNotMatch(server, /if \(!pred\) return reply\(\{ ok: false, error: "no-prediction" \}\);\n\s+fighterSpecPredictions\.delete\(key\);/);
});

test("O-NEW226: quickplay-cancel は登録ソケット本人だけ", () => {
  assert.match(server, /O-NEW226: キュー登録したソケット本人からの取消だけを受ける/);
  assert.match(server, /entry\.socketId !== socket\.id/);
  assert.match(server, /error: "not-owner"/);
});

test("O-NEW227: create/quickplay/rematch は操作IDで dedupe される", () => {
  assert.match(server, /function fighterOpDedupeBegin\(userId, event, payload\)/);
  for (const ev of ["fighter:create", "fighter:quickplay", "fighter:rematch"]) {
    assert.match(server, new RegExp(`fighterOpDedupeBegin\\((userId|socket\\.data\\.userId), "${ev}", payload\\)`));
  }
  assert.match(net, /FIGHTER_OP_ID_EVENTS/);
  assert.match(net, /__opId: opId/);
  assert.match(net, /op\.settle\(res\.error === "timeout"\)/);
});

test("O-NEW228: 通報は接点のある相手だけ (試合同席 or 過去対戦相手)", () => {
  assert.match(server, /O-NEW228: 試合指定なしは過去の対戦相手/);
  assert.match(server, /prisma\.fighterPastOpponent\.findUnique/);
  assert.match(server, /!memberIds\.has\(targetUserId\) \|\| !memberIds\.has\(userId\)/);
  assert.match(server, /if \(row\.userId === userId\) return reply\(\{ ok: false, error: "invalid-target" \}\); \/\/ O-NEW228/);
});
