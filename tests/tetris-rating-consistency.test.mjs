// テトリス戦闘力の計算・表示・履歴・ランキングの整合性の回帰テスト (2026-12-18)。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadTs } from "./helpers/loadTs.mjs";

const require = createRequire(import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

const {
  tetrisRatingK,
  capTetrisLoss,
} = require("../src/lib/tetrisRatingMath");
const {
  TETRIS_RATING_HISTORY_WINDOW,
  hasRepeatedTetrisDisconnect,
  tetrisHistoryReason,
  tetrisHistoryMatchId,
  applyTetrisDisconnectPenalty,
} = require("../src/lib/tetrisDisconnectPolicy");
const {
  compareTetrisRanking,
  tetrisAheadWhere,
} = require("../src/lib/tetrisRanking");

const rank = loadTs("src/lib/tetrisRank.ts");
const ratingFun = loadTs("src/lib/ratingFun.ts");

test("disconnect history records the winner as opponent-disconnect, not disconnect", () => {
  assert.equal(tetrisHistoryReason("winner", "loser", "disconnect"), "opponent-disconnect");
  assert.equal(tetrisHistoryReason("loser", "loser", "disconnect"), "disconnect");
  assert.equal(tetrisHistoryReason("winner", "loser", "ko"), "ko");

  // 相手の切断で勝った行は、その人の反復切断判定に数えない。
  const history = [
    { reason: "opponent-disconnect" },
    { reason: "ko" },
  ];
  assert.equal(hasRepeatedTetrisDisconnect(history, "disconnect"), false);
  // 自分が切断した行があれば 2 回目以降として扱う。
  assert.equal(hasRepeatedTetrisDisconnect([{ reason: "disconnect" }], "disconnect"), true);
  assert.equal(TETRIS_RATING_HISTORY_WINDOW, 15);

  // 無効試合を挟んだ反復切断も固定の加減点になる。
  const penalized = applyTetrisDisconnectPenalty({
    voidMatch: true, voidReason: "short", winnerDelta: 0, loserDelta: 0,
  }, true);
  assert.equal(penalized.voidMatch, false);
  assert.equal(penalized.winnerDelta, 5);
  assert.equal(penalized.loserDelta, -10);
});

test("history rows are keyed per game so rematches are not dropped by the unique constraint", () => {
  assert.equal(tetrisHistoryMatchId("ABC123", 0), "ABC123:0");
  assert.equal(tetrisHistoryMatchId("ABC123", 1), "ABC123:1");
  assert.equal(tetrisHistoryMatchId("ABC123", undefined), "ABC123:0");
  assert.notEqual(tetrisHistoryMatchId("ABC123", 0), tetrisHistoryMatchId("ABC123", 1));
});

test("server.js keeps the history-reason, per-game history and serialized-rating fixes", () => {
  const server = read("../server.js");
  assert.match(server, /tetrisHistoryReason\(winnerUserId, loserUserId, reason\)/);
  assert.match(server, /tetrisHistoryReason\(loserUserId, loserUserId, reason\)/);
  assert.match(server, /tetrisHistoryMatchId\(match\.id, round\)/);
  // 直列化は既存のユーザー単位チェーン (tetrisRatingChains) を使う。
  assert.match(server, /tetrisRatingChains/);
  assert.match(server, /function tetrisScheduleRating\(/);
  assert.match(server, /await pending/);
  assert.match(server, /Math\.max\(1, Math\.floor\(winnerDelta \/ 2\)\)/);
});

test("displayed upset bonus preview matches the server K factors (24/20/16)", () => {
  // 格上撃破ボーナスは K 値に比例する。表示用プレビューがサーバーの K とずれると
  // 「最大+2」表記と実際の増加が食い違う。
  for (const [games, rating] of [[0, 1500], [9, 1500], [10, 1500], [10, 2100], [100, 2500]]) {
    const k = tetrisRatingK(games, rating);
    for (const diff of [100, 200, 400]) {
      const expected = Math.round(Math.min(2, diff * 0.01) * (k / 32));
      assert.equal(
        rank.tetrisUpsetBonusPreview(rating, rating + diff, games),
        expected,
        `games=${games} rating=${rating} diff=${diff}`,
      );
    }
  }
  // 相手が格下ならボーナスなし。
  assert.equal(rank.tetrisUpsetBonusPreview(1800, 1500, 5), 0);
});

test("rating breakdown accounts for disconnect bonus and penalty so parts sum to delta", () => {
  // 切断相手ボーナス (+5) が delta に含まれていても「基本」に混ざらない。
  const winner = { delta: 15, streakBonus: 2, disconnectBonus: 5 };
  assert.equal(ratingFun.ratingBreakdownText(winner), "基本+8 ・ 連勝+2 ・ 切断相手+5");
  assert.equal(
    ratingFun.ratingBreakdown(winner).reduce((a, p) => a + p.value, 0),
    winner.delta,
  );
  // 反復切断ペナルティ (-10) は独立した行になる。
  const loser = { delta: -24, disconnectPenalty: 10 };
  assert.equal(ratingFun.ratingBreakdownText(loser), "基本-14 ・ 切断-10");
  assert.equal(
    ratingFun.ratingBreakdown(loser).reduce((a, p) => a + p.value, 0),
    loser.delta,
  );
});

test("ranking order and myRank use the same tie-break (rating, wins, updatedAt)", () => {
  const a = { userId: "a", rating: 1600, wins: 10, updatedAt: new Date("2026-12-18T00:00:00Z") };
  const b = { userId: "b", rating: 1600, wins: 12, updatedAt: new Date("2026-12-18T01:00:00Z") };
  const c = { userId: "c", rating: 1600, wins: 12, updatedAt: new Date("2026-12-17T00:00:00Z") };
  assert.equal([b, a, c].sort(compareTetrisRanking)[0].userId, "c");
  assert.equal([b, a, c].sort(compareTetrisRanking)[1].userId, "b");
  assert.equal([b, a, c].sort(compareTetrisRanking)[2].userId, "a");

  // 自分と同点の行も勝数・更新順で「上」に数えられる。
  const ahead = tetrisAheadWhere(1600, 10, a.updatedAt);
  assert.deepEqual(ahead[0], { rating: { gt: 1600 } });
  assert.deepEqual(ahead[1], { rating: 1600, wins: { gt: 10 } });
  assert.deepEqual(ahead[2], {
    rating: 1600, wins: 10, updatedAt: { lt: a.updatedAt },
  });

  const route = read("../src/app/api/games/tetris-rank/route.ts");
  assert.match(route, /tetrisAheadWhere\(me\.rating, me\.wins, meUpdatedAt\)/);
  assert.match(route, /entries\.sort\(compareTetrisRanking\)/);
});

test("even capped or abnormal losses never exceed the loss cap before disconnect penalty", () => {
  assert.equal(capTetrisLoss(19), 19);
  assert.equal(capTetrisLoss(20), 20);
  assert.equal(capTetrisLoss(99), 20);
});

test("rank bands match between server.js and tetrisRank.ts (VIP/魔境/神/桜井)", () => {
  const server = read("../server.js");
  const block = server.match(/const TETRIS_RANK_BANDS = \[([\s\S]*?)\];/)[1];
  const serverBands = [...block.matchAll(/\[(\d+), "([^"]+)"\]/g)]
    .map((m) => [Number(m[1]), m[2]]).reverse();
  const tsBands = rank.TETRIS_RANK_BANDS.map((b) => [b.min, b.name]);
  assert.deepEqual(tsBands, serverBands);
  assert.equal(rank.tetrisRankOf(1799).name, "プラチナ");
  assert.equal(rank.tetrisRankOf(1800).name, "VIP");
  assert.equal(rank.tetrisRankOf(2350).name, "魔境まであと2-3勝");
  assert.equal(rank.tetrisRankOf(3499).name, "神(3)");
  assert.equal(rank.tetrisRankOf(3500).name, "桜井");
  assert.equal(rank.tetrisNextRank(3500), null);
});
