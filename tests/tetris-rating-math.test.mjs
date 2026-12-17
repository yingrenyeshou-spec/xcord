import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { tetrisRatingK, capTetrisLoss } = require("../src/lib/tetrisRatingMath");

test("rating K factors are lower during placement and regular matches", () => {
  assert.equal(tetrisRatingK(0, 1500), 28);
  assert.equal(tetrisRatingK(9, 1500), 28);
  assert.equal(tetrisRatingK(10, 1500), 24);
  assert.equal(tetrisRatingK(10, 2100), 18);
});

test("ordinary rating loss is capped at 20 points", () => {
  assert.equal(capTetrisLoss(13), 13);
  assert.equal(capTetrisLoss(21), 20);
  assert.equal(capTetrisLoss(40), 20);
});
