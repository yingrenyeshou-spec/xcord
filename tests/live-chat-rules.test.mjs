import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const source = readFileSync(fileURLToPath(new URL("../src/lib/liveChatRules.ts", import.meta.url)), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const moduleRef = { exports: {} };
new Function("module", "exports", compiled)(moduleRef, moduleRef.exports);
const m = moduleRef.exports;

test("slow mode value is normalised to allowed options", () => {
  assert.equal(m.normalizeSlowMode(10), 10);
  assert.equal(m.normalizeSlowMode("30"), 30);
  assert.equal(m.normalizeSlowMode(7), 0);
  assert.equal(m.normalizeSlowMode(undefined), 0);
  assert.equal(m.normalizeSlowMode(-5), 0);
});

test("slow mode wait seconds rounds up and ends at zero", () => {
  const t0 = 1_000_000;
  assert.equal(m.slowModeWaitSeconds(t0, t0 + 2_500, 5), 3);
  assert.equal(m.slowModeWaitSeconds(t0, t0 + 5_000, 5), 0);
  assert.equal(m.slowModeWaitSeconds(null, t0, 5), 0);
  assert.equal(m.slowModeWaitSeconds(t0, t0 + 1, 0), 0);
});

test("duplicate detection ignores width, case and spacing but expires", () => {
  const t0 = 1_000_000;
  const last = { content: "ＨＥＬＬＯ  world", createdAt: t0 };
  assert.equal(m.isDuplicateChat(last, "hello world", t0 + 3_000), true);
  assert.equal(m.isDuplicateChat(last, "hello there", t0 + 3_000), false);
  assert.equal(m.isDuplicateChat(last, "hello world", t0 + 16_000), false);
  assert.equal(m.isDuplicateChat(null, "x", t0), false);
});
