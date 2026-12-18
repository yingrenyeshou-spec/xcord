// テトリス・ゲスト戦闘力の救済 (自動承認判定・統合計算) のテスト
// (2026-12-18)。対象: src/lib/tetrisGuestRecovery.ts の純関数。
// トランザクション実行 (mergeGuestRatingsInTx) はここでは扱わない。

import test from "node:test";
import assert from "node:assert/strict";

const { loadTs } = await import("./helpers/loadTs.mjs");
const { shouldAutoApproveGuestRecovery, mergeTetrisGuestRatings } = loadTs(
  "src/lib/tetrisGuestRecovery.ts",
  { "./prisma": { prisma: {} } },
);

const NOW = new Date("2026-12-18T12:00:00.000Z");
const daysAgo = (days) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

test("auto-approve: 14日以上未使用 かつ rating < 1900 のみ", () => {
  assert.equal(
    shouldAutoApproveGuestRecovery({ rating: 1500, updatedAt: daysAgo(14) }, NOW),
    true,
  );
  assert.equal(
    shouldAutoApproveGuestRecovery({ rating: 1899, updatedAt: daysAgo(30) }, NOW),
    true,
  );
  // 14日未満は審査行き。
  assert.equal(
    shouldAutoApproveGuestRecovery(
      { rating: 1500, updatedAt: new Date(daysAgo(14).getTime() + 1) },
      NOW,
    ),
    false,
  );
  assert.equal(
    shouldAutoApproveGuestRecovery({ rating: 1500, updatedAt: daysAgo(1) }, NOW),
    false,
  );
  // 高戦闘力は放置されていても審査行き。
  assert.equal(
    shouldAutoApproveGuestRecovery({ rating: 1900, updatedAt: daysAgo(90) }, NOW),
    false,
  );
  assert.equal(
    shouldAutoApproveGuestRecovery({ rating: 2400, updatedAt: daysAgo(90) }, NOW),
    false,
  );
});

const row = (overrides = {}) => ({
  guestKeyHash: "old-hash",
  displayName: "旧ゲスト名",
  nameKey: "旧ゲスト名",
  rating: 1700,
  wins: 30,
  losses: 20,
  peak: 1850,
  streak: 4,
  bestStreak: 9,
  dailyGainDate: "2026-12-01",
  dailyGainToday: 40,
  lastIpHash: "old-ip",
  updatedAt: daysAgo(20),
  ...overrides,
});

test("merge: rating/peak/bestStreak は max、勝敗合算、streak 0、名前は旧", () => {
  const merged = mergeTetrisGuestRatings(
    row(),
    row({
      guestKeyHash: "new-hash",
      displayName: "新しい名前",
      nameKey: "新しい名前",
      rating: 1800,
      wins: 5,
      losses: 2,
      peak: 1820,
      streak: -2,
      bestStreak: 3,
      dailyGainDate: "2026-12-18",
      dailyGainToday: 10,
      lastIpHash: "new-ip",
      updatedAt: NOW,
    }),
  );
  assert.deepEqual(merged, {
    displayName: "旧ゲスト名",
    nameKey: "旧ゲスト名",
    rating: 1800,
    wins: 35,
    losses: 22,
    peak: 1850,
    streak: 0,
    bestStreak: 9,
    dailyGainDate: "2026-12-18",
    dailyGainToday: 10,
    lastIpHash: "new-ip",
  });
});

test("merge: 新行が無ければ旧の値で作成 (streak だけ 0)", () => {
  const merged = mergeTetrisGuestRatings(row(), null);
  assert.equal(merged.rating, 1700);
  assert.equal(merged.wins, 30);
  assert.equal(merged.losses, 20);
  assert.equal(merged.peak, 1850);
  assert.equal(merged.bestStreak, 9);
  assert.equal(merged.streak, 0);
  assert.equal(merged.displayName, "旧ゲスト名");
  assert.equal(merged.dailyGainDate, "2026-12-01");
  assert.equal(merged.dailyGainToday, 40);
});

test("merge: dailyGain は同日なら大きい方 (上限リセット防止)", () => {
  const merged = mergeTetrisGuestRatings(
    row({ dailyGainDate: "2026-12-18", dailyGainToday: 80 }),
    row({ dailyGainDate: "2026-12-18", dailyGainToday: 10 }),
  );
  assert.equal(merged.dailyGainDate, "2026-12-18");
  assert.equal(merged.dailyGainToday, 80);
  const merged2 = mergeTetrisGuestRatings(
    row({ dailyGainDate: null, dailyGainToday: 0 }),
    row({ dailyGainDate: "2026-12-18", dailyGainToday: 10 }),
  );
  assert.equal(merged2.dailyGainDate, "2026-12-18");
  assert.equal(merged2.dailyGainToday, 10);
});
