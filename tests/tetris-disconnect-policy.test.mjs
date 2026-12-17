import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  TETRIS_RATING_HISTORY_WINDOW,
  hasRepeatedTetrisDisconnect,
  applyTetrisDisconnectPenalty,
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
