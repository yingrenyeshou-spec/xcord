// O-NEW229〜238 (オンライン編 2026-12-19 01:06) の回帰テスト。
// server.js は起動なしに読めないため経路の静的確認で検証する
// (実機・複数タブ確認は別途)。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const server = readFileSync(new URL("../server.js", import.meta.url), "utf8");
const inputHandler = server.slice(
  server.indexOf('socket.on("fighter:input"'),
  server.indexOf('socket.on("fighter:ready"'),
);

test("O-NEW229: 入力tick省略・過去刻み・協力bits2で遅延Dを迂回できない", () => {
  assert.match(server, /function fighterEffectiveInputTick\(match, slot, claimedTick\)/);
  assert.match(server, /const floorTick = simTick - oneWayTicks - 2;/);
  assert.match(inputHandler, /effectiveTick = fighterEffectiveInputTick\(match, slot, tick\);/);
  // tick省略は到着tick刻みでキューへ (遅延なし直入り経路が無い)
  assert.match(inputHandler, /effectiveTick = match\.simTick \|\| 0;/);
  assert.match(inputHandler, /fighterQueueInput\(match, slot, effectiveTick, input\);/);
  assert.doesNotMatch(inputHandler, /\} else \{\n\s+match\.inputs\[slot\] = input;\n\s+\}/);
  // 協力2人目も同じ実効tickでキューへ
  assert.match(inputHandler, /fighterQueueInput\(match, coopSlot, effectiveTick, input2\);/);
  assert.match(inputHandler, /match\.hasTickedInput\[coopSlot\] = true;/);
  // 解決フォールバックは到着直後入力へ戻らない
  assert.match(server, /return match\.lastApplied\[slot\] \|\| FIGHTER_EMPTY_INPUT;/);
});

test("O-NEW230: create/join に対戦中所属ガードがある", () => {
  assert.match(server, /otherFightingCreate/);
  assert.match(server, /otherFightingJoin = fighterOtherPlayerMatch\(socket, match\)/);
  assert.match(server, /otherFightingJoinNew/);
  const create = server.slice(server.indexOf('socket.on("fighter:create"'), server.indexOf('socket.on("fighter:quickplay"'));
  assert.match(create, /error: "in-match"/);
});

test("O-NEW231: opId dedupe は上限付き・定期掃除・登録はレート制限後", () => {
  assert.match(server, /const FIGHTER_OP_DEDUPE_MAX = 4096;/);
  assert.match(server, /function fighterOpDedupeLookup\(userId, event, payload\)/);
  assert.match(server, /if \(fighterOpDedupe\.size >= FIGHTER_OP_DEDUPE_MAX\) return null;/);
  // 呼び出しごとの全走査が無い (掃除は間隔ガード付き)
  assert.match(server, /now - fighterOpDedupeLastSweepAt < 5000/);
  for (const ev of ["fighter:create", "fighter:quickplay", "fighter:rematch"]) {
    const lookupAt = server.indexOf(`fighterOpDedupeLookup(`);
    assert.ok(lookupAt >= 0, ev);
    const beginAt = server.indexOf(`fighterOpDedupeBegin(`, server.indexOf(`"${ev}"`) - 200);
    assert.ok(beginAt >= 0, ev);
  }
});

test("O-NEW232: 観戦参加は確定直前に再確認する", () => {
  const spec = server.slice(server.indexOf('socket.on("fighter:spectate"'), server.indexOf('socket.on("fighter:unspectate"'));
  assert.match(spec, /O-NEW232: await 中の変化を確定直前に再確認する/);
  assert.match(spec, /if \(match\.kickedUserIds instanceof Set && match\.kickedUserIds\.has\(userId\)\) return reply\(\{ ok: false, error: "kicked" \}\);/);
  assert.match(spec, /listNow\.length \+ pendingNow\.length >= maxSpec/);
  assert.match(spec, /const existingNow = listNow\.find\(\(s\) => s\.userId === userId\);/);
});

test("O-NEW233: 観戦予想の抽選は試合参加者本人も除外する", () => {
  assert.match(server, /participantUserIds: \(live\.players \|\| \[\]\)\.map/);
  assert.match(server, /clean\.participantUserIds = proof\.participantUserIds\.slice\(0, 8\);/);
  const specRandom = server.slice(server.indexOf('socket.on("fighter:spec-random"'), server.indexOf('socket.on("fighter:spec-predict"'));
  assert.match(specRandom, /candData\.participantUserIds\.includes\(socket\.data\.userId\)/);
  assert.match(specRandom, /participantSkipIds\.push\(cand\.id\);/);
  // 参加者一覧は返却ホワイトリストに無い (クライアントへ漏れない)
  assert.doesNotMatch(server, /FIGHTER_REPLAY_TOP_KEYS = \[[^\]]*participantUserIds/);
});

test("O-NEW234: over キックでスロットとリマッチ申込を空ける", () => {
  const kick = server.slice(server.indexOf('socket.on("fighter:arena-kick"'), server.indexOf('socket.on("fighter:report-player"'));
  assert.match(kick, /O-NEW234: 試合終了後 \(over\) のキックはスロットを空けて/);
  assert.match(kick, /if \(Array\.isArray\(match\.rematchRequests\)\) match\.rematchRequests\[i\] = null;/);
});

test("O-NEW235: 連戦減衰は0.25まで・3戦目以降ボーナスなし・FFA他ボーナスも減衰", () => {
  assert.match(server, /h\.count === 2 \? 0\.5 : 0\.25; \/\/ O-NEW235/);
  assert.match(server, /streakBonus = streakDecay <= 0\.5 \? 0 :/);
  assert.match(server, /let bonusDecay = decayMult;/);
  assert.match(server, /comebackBonus = Math\.round\(comebackBonus \* bonusDecay\);/);
});

test("O-NEW236: 脱落済み退出者の結果行は切断理由にならない", () => {
  assert.match(server, /const eliminatedDiscSlots = new Set\(/);
  assert.match(server, /if \(eliminatedDiscSlots\.has\(slot\) && rowReason === "disconnect"\) rowReason = "ko";/);
});

test("O-NEW237: 別タブの leave/切断/所属解除で QP 待機が無言で消えない", () => {
  assert.match(server, /function fighterQuickplayRemove\(userId, reason, onlySocketId\)/);
  assert.match(server, /if \(onlySocketId && entry\.socketId && entry\.socketId !== onlySocketId\) return false;/);
  assert.match(server, /fighterQuickplayRemove\(socket\.data\.userId, null, socket\.id\);/);
  assert.match(server, /fighterQuickplayRemove\(uid, "replaced"\);/);
  assert.match(server, /fighterClearOtherAffiliations\(socket, null, \{ keepQp: true \}\);/);
});

test("O-NEW238: QP RTT再計測は申告pingで先送りできず ack 無応答で外れる", () => {
  assert.match(server, /entry\.lastServerPingAt = Date\.now\(\);/);
  assert.match(server, /now - entry\.lastServerPingAt >= FIGHTER_QP_PING_MS/);
  const ping = server.slice(server.indexOf('socket.on("fighter:quickplay-ping"'), server.indexOf('socket.on("fighter:leave"'));
  assert.match(ping, /entry\.lastClientPingAt = Date\.now\(\);/);
  assert.doesNotMatch(ping, /entry\.lastPingAt = Date\.now\(\);/);
  assert.match(server, /cur\.lastServerPingAt === sentAt\) fighterQuickplayRemove\(entry\.userId, "unstable"\);/);
});
