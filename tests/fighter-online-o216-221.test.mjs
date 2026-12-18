// O-NEW216〜221 (オンライン編 2026-12-18) の回帰テスト。
// server.js は起動なしに読めないため、経路の静的確認＋ratingFun の
// 純関数で検証する (実機・複数タブ確認は別途)。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const server = readFileSync(new URL("../server.js", import.meta.url), "utf8");
const online = readFileSync(new URL("../src/components/games/FighterOnline.tsx", import.meta.url), "utf8");
const R = loadTs("src/lib/ratingFun.ts");

test("O-NEW216: ポーズ原因が分離され resume はユーザーポーズだけ解く", () => {
  assert.match(server, /function fighterSyncPauseStatus\(match\)/);
  assert.match(server, /match\.userPausedBy != null \|\| fighterDisconnectPausedSlots\(match\)\.length > 0/);
  // resume ビットはユーザーポーズが無ければ無効 (切断ポーズを解けない)
  assert.match(server, /function fighterHandleResume\(match, slot\) \{\n(?:.*\n)*?\s+if \(match\.userPausedBy == null\) return;/);
  // CPU代打・復帰・猶予切れは切断原因だけ外し、再開時は resumed を送る
  assert.match(server, /fighterReleaseDisconnectPause\(match, \[slot\]\)/);
  assert.match(server, /fighterReleaseDisconnectPause\(match, liveSlots\)/);
  assert.match(server, /fighterReleaseDisconnectPause\(match, \[goneSlot\]\)/);
  // ユーザーポーズ中の相手切断でも原因を積んで通知する
  assert.match(server, /const pauseSlots = \[slot, \.\.\.\(coopSlot >= 0 \? \[coopSlot\] : \[\]\)\]\.filter\(fighterAlive\)/);
  // クライアントは stillPaused で再開トーストを出さず、実再開でバナーを消す
  assert.match(online, /if \(!info\.stillPaused\) setOpponentReconnecting\(false\)/);
});

test("O-NEW217: 協力キックは全スロットを空ける", () => {
  assert.match(server, /const targetSlots = match\.players\.map\(\(p, i\) => \(p && p\.userId === targetUserId \? i : -1\)\)\.filter\(\(i\) => i >= 0\)/);
  assert.match(server, /fighterArenaKickReturnToLobby\(match, targetSlots\)/);
  assert.match(server, /for \(const kickedSlot of kickedSlots\) fighterArenaPromoteQueueToSlot\(match, kickedSlot\)/);
  assert.match(server, /for \(const i of targetSlots\) fighterArenaPromoteQueueToSlot\(match, i\)/);
});

test("O-NEW218: 待機列の確定直前再確認とリング在籍者の昇格除外", () => {
  assert.match(server, /O-NEW218: 確定直前に重複を再確認する/);
  assert.match(server, /if \(match\.waitingQueue\.some\(\(q\) => q\.userId === userId\)\) \{\n\s+fighterClearOtherAffiliations\(socket, match, \{ keepQueueInKeep: true, keepPendingInKeep: true \}\);\n\s+fighterArenaRebindQueue\(match, socket\);/);
  // 同じアリーナのリング在籍者は昇格候補から外れる
  assert.match(server, /if \(match && Array\.isArray\(match\.players\) && match\.players\.some\(\(pp\) => pp && pp\.userId === userId\)\) return true;/);
});

test("O-NEW219: 連勝ボーナスに連戦減衰が掛かる", () => {
  assert.equal(R.ratingStreakBonus(2), 0);
  assert.equal(R.ratingStreakBonus(3), 2);
  assert.equal(R.ratingStreakBonus(6), 8);
  assert.equal(R.ratingStreakBonus(6, 0.7), 6);
  assert.equal(R.ratingStreakBonus(6, 0.5), 4);
  assert.match(server, /streakBonus = streakDecay <= 0\.5 \? 0 : Math\.round\(Math\.min\(8, \(winStreakAfter - 2\) \* 2\) \* streakDecay\)/);
  // FFA/チーム戦も対戦相手ペアを記録して次回の減衰に使う
  assert.match(server, /O-NEW219: FFA\/チーム戦も対戦相手ペアを記録し/);
});

test("O-NEW220: 脱落済み切断は ragequit・凍結・ペナルティ対象外 (3人以上)", () => {
  assert.match(server, /const eliminatedDisconnectSlots = new Set\(/);
  assert.match(server, /const meaningfulDisconnectInfos = disconnectInfos\.filter\(\(d\) => d && !eliminatedDisconnectSlots\.has\(d\.slot\)\)/);
  assert.match(server, /const ragequit = meaningfulDisconnectInfos\.some/);
  assert.match(server, /match\.cpuSlots\[i\] && !eliminatedDisconnectSlots\.has\(i\)\) score = 0/);
  // 脱落済みスロットでは試合を止めず CPU代打も付けない
  assert.match(server, /O-NEW220: 脱落済みスロットにCPU代打は付けない/);
});

test("O-NEW221: 共有リプレイのタイトルが観戦予想に漏れない", () => {
  // spec-random ack に title を含めない
  const ack = server.match(/return reply\(\{ ok: true, id: row\.id,[^}]*fighterStripReplayResult\(row\.data\) \}\);/);
  assert.ok(ack, "spec-random ack が見つかる");
  assert.doesNotMatch(ack[0], /title/);
  // タイトル付きは抽選対象から外す (一覧で見たタイトルで結果が分からない)
  assert.match(server, /OR: \[\{ title: null \}, \{ title: "" \}\]/);
});
