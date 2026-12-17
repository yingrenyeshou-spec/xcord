import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  TETRIS_RATING_HISTORY_WINDOW,
  hasRepeatedTetrisDisconnect,
  applyTetrisDisconnectPenalty,
  tetrisHistoryReason,
  tetrisRatingHistoryKey,
} = require("../src/lib/tetrisDisconnectPolicy");

test("repeat disconnect penalty starts at the second disconnect in 15 ranked matches", () => {
  assert.equal(TETRIS_RATING_HISTORY_WINDOW, 15);
  assert.equal(hasRepeatedTetrisDisconnect([{ reason: "ko" }], "disconnect"), false);
  assert.equal(hasRepeatedTetrisDisconnect([{ reason: "disconnect" }], "disconnect"), true);
  assert.equal(hasRepeatedTetrisDisconnect([{ reason: "disconnect" }], "ko"), false);

  assert.deepEqual(applyTetrisDisconnectPenalty({
    voidMatch: false,
    winnerDelta: 12,
    loserDelta: -14,
  }, true), {
    voidMatch: false,
    winnerDelta: 17,
    loserDelta: -24,
    disconnectBonus: 5,
    disconnectPenalty: 10,
  });
});

test("a repeated short-match disconnect still applies the fixed rating adjustment", () => {
  assert.deepEqual(applyTetrisDisconnectPenalty({
    voidMatch: true,
    voidReason: "short",
    winnerDelta: 0,
    loserDelta: 0,
  }, true), {
    voidMatch: false,
    voidReason: null,
    winnerDelta: 5,
    loserDelta: -10,
    disconnectBonus: 5,
    disconnectPenalty: 10,
  });
});

test("guest match history uses the hashed guest key", () => {
  assert.equal(tetrisRatingHistoryKey("guest:secret", true, "hashed"), "guest:hashed");
  assert.equal(tetrisRatingHistoryKey("user-id", false, ""), "user:user-id");
});

test("the winner of a disconnect match does not get a disconnect history row", () => {
  // 相手に切断された人が、自分の最初の切断で反復切断扱いにならない。
  const winnerRow = { reason: tetrisHistoryReason("disconnect", true) };
  const loserRow = { reason: tetrisHistoryReason("disconnect", false) };
  assert.equal(winnerRow.reason, "opponent-disconnect");
  assert.equal(loserRow.reason, "disconnect");
  assert.equal(hasRepeatedTetrisDisconnect([winnerRow], "disconnect"), false);
  assert.equal(hasRepeatedTetrisDisconnect([loserRow], "disconnect"), true);
  assert.equal(tetrisHistoryReason("ko", true), "ko");
  assert.equal(tetrisHistoryReason("ko", false), "ko");
});
