// アカウントミラー同期 (2026-12-19): ゲーマーレベル等がサイト移行で
// 1 からにならないための回帰テスト。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const sync = loadTs("src/lib/accountSync.ts");
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("gamestats マージ: XP は大きい方を採用し、レベルが下がらない", () => {
  const oldOrigin = JSON.stringify({ v: 1, xp: 5000, games: { tetris: { played: 10, wins: 4, losses: 6, draws: 0, streak: 1, bestStreak: 3 } }, records: {}, achievements: { first_play: 100 }, daily: { date: "2026-12-18", done: true, streak: 2, lastDoneDate: "2026-12-18" } });
  const fresh = JSON.stringify({ v: 1, xp: 30, games: { tetris: { played: 1, wins: 1, losses: 0, draws: 0, streak: 1, bestStreak: 1 } }, records: {}, achievements: {}, daily: { date: "2026-12-19", done: false, streak: 0, lastDoneDate: null } });
  const merged = JSON.parse(sync.mergeGameStatsRaw(fresh, oldOrigin));
  assert.equal(merged.xp, 5000);
  assert.equal(merged.games.tetris.played, 10);
  assert.equal(merged.games.tetris.wins, 4);
  assert.equal(merged.achievements.first_play, 100);
  assert.equal(merged.daily.date, "2026-12-19");
  assert.equal(merged.daily.streak, 2);
});

test("gamestats マージ: 記録はスコア max・タイム min、実績は和集合", () => {
  const a = JSON.stringify({ xp: 100, games: {}, records: { "game2048:score": 8000, "memory:normal:time": 55 }, achievements: { a: 200 }, daily: null });
  const b = JSON.stringify({ xp: 200, games: {}, records: { "game2048:score": 3000, "memory:normal:time": 40 }, achievements: { b: 300 }, daily: null });
  const merged = JSON.parse(sync.mergeGameStatsRaw(a, b));
  assert.equal(merged.xp, 200);
  assert.equal(merged.records["game2048:score"], 8000);
  assert.equal(merged.records["memory:normal:time"], 40);
  assert.deepEqual(Object.keys(merged.achievements).sort(), ["a", "b"]);
});

test("ミラー対象: ゲーマーレベル・フォートナイト所有物・名前プロフィール等を含む", () => {
  const allKeys = Object.values(sync.MIRROR_BUNDLES).flatMap((specs) =>
    specs.map((s) => s.key ?? s.prefix),
  );
  for (const key of [
    "xcord.gamestats.v1",
    "xcord:fortnite:cosmetics",
    "xcord:fortnite:currency",
    "xcord:fortnite:battlepass",
    "xcord:fighter:name-profiles",
    "xcord:fighter:keyconfig",
    "xcord:rhythm:best:",
    "xcord.2048.best",
    "xcord:mario:save:v1",
    "xcord:tetris-handling",
  ]) {
    assert.ok(allKeys.includes(key), `ミラー対象に ${key} が無い`);
  }
  // クリッカー本体は既存の saveProgress 配線があるため二重同期しない
  assert.ok(!allKeys.includes("xcord.clicker.save"));
});

test("配線: ログイン時にミラー同期を開始し、リセットはマーカーで伝播する", () => {
  const providers = read("../src/components/Providers.tsx");
  assert.ok(providers.includes("syncAccountMirror(userId)"));
  const stats = read("../src/lib/gameStats.ts");
  assert.ok(stats.includes('localStorage.setItem("xcord.gamestats.resetAt"'));
  const route = read("../src/app/api/account/progress/route.ts");
  assert.ok(route.includes("account:progress:${userId}`, 60, 60_000"));
});
